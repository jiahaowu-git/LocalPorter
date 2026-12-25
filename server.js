#!/usr/bin/env node
/**
 * LocalPorter — 局域网 / 公网隧道的文件互传
 * 零依赖：只使用 Node.js 内置模块（Node 18+）。
 *
 * 用法：node server.js [--port 8787] [--no-open] [--tunnel] [--help]
 */
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { pipeline, Transform } from 'node:stream';
import { extractTunnelUrl, findCloudflared, findSsh } from './lib/tunnel.js';
import { localSystemName, reverseDnsName, netbiosName } from './lib/device-name.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP = { name: 'LocalPorter', version: '1.3.0' };
const PUBLIC_DIR = path.join(__dirname, 'public');
const DEFAULT_PORT = 8787;

// ---------------------------------------------------------------------------
// 命令行参数
// ---------------------------------------------------------------------------
function printHelp() {
  const lines = [
    '',
    '  LocalPorter · 局域网 / 公网隧道的文件互传  v' + APP.version,
    '',
    '  用法：',
    '    node server.js [选项]',
    '',
    '  基本选项：',
    '    -p, --port <端口>             指定监听端口（默认 ' + DEFAULT_PORT + '；被占用时自动尝试下一个端口）',
    '        --no-open                 启动后不自动打开浏览器',
    '    -h, --help                    显示本帮助',
    '    -v, --version                 显示版本号',
    '',
    '  公网隧道（对方不在同一网段 / 异地时使用，对方仍然只需浏览器）：',
    '        --tunnel                  启动时自动开启公网隧道（默认 Cloudflare；代理/TUN 环境建议配 --tunnel-provider ssh）',
    '        --tunnel-provider <名称>  隧道方式：cloudflared（默认）或 ssh（localhost.run 免费线路）',
    '        --tunnel-cmd <命令>       使用自定义隧道命令；{port} 会替换为本地端口，从输出中识别公网地址',
    '        --cloudflared <路径>      指定 cloudflared 可执行文件（默认查找 bin/ 目录或 PATH）',
    '',
    '  示例：',
    '    npm start                                             启动服务并自动打开主机页面',
    '    npm run start:tunnel                                  启动并自动开启 SSH 隧道（兼容性更好）',
    '    node server.js --tunnel --tunnel-provider cloudflared 启动并自动开启 Cloudflare 隧道',
    '    node server.js --tunnel-cmd "ngrok http {port}"       使用自定义隧道命令',
    '    node server.js -p 9000 --no-open                      指定端口且不打开浏览器',
    '',
  ];
  console.log(lines.join('\n'));
}

function parseArgs(argv) {
  const opts = {
    port: null, open: true, help: false, version: false,
    tunnel: false, tunnelProvider: null, tunnelCmd: null, cloudflared: null,
  };
  const envPort = process.env.PORT ? Number(process.env.PORT) : null;
  if (envPort !== null) opts.port = envPort;

  const fail = (msg) => {
    console.error('参数错误：' + msg);
    console.error('使用 --help 查看用法。');
    process.exit(1);
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '-v' || a === '--version') opts.version = true;
    else if (a === '--no-open') opts.open = false;
    else if (a === '--tunnel') opts.tunnel = true;
    else if (a === '-p' || a === '--port') {
      const v = argv[++i];
      if (v === undefined) fail('--port 需要一个端口号');
      opts.port = Number(v);
    } else if (a.startsWith('--port=')) {
      opts.port = Number(a.slice('--port='.length));
    } else if (a === '--tunnel-provider') {
      const v = argv[++i];
      if (v === undefined) fail('--tunnel-provider 需要一个值（cloudflared 或 ssh）');
      opts.tunnelProvider = v;
    } else if (a.startsWith('--tunnel-provider=')) {
      opts.tunnelProvider = a.slice('--tunnel-provider='.length);
    } else if (a === '--tunnel-cmd') {
      const v = argv[++i];
      if (v === undefined) fail('--tunnel-cmd 需要一条命令');
      opts.tunnelCmd = v;
    } else if (a.startsWith('--tunnel-cmd=')) {
      opts.tunnelCmd = a.slice('--tunnel-cmd='.length);
    } else if (a === '--cloudflared') {
      const v = argv[++i];
      if (v === undefined) fail('--cloudflared 需要一个可执行文件路径');
      opts.cloudflared = v;
    } else if (a.startsWith('--cloudflared=')) {
      opts.cloudflared = a.slice('--cloudflared='.length);
    } else {
      fail('未知参数 ' + a);
    }
  }

  if (opts.port === null) opts.port = DEFAULT_PORT;
  if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) fail('端口号必须是 0–65535 的整数');

  if (opts.tunnelProvider !== null) {
    const p = String(opts.tunnelProvider).toLowerCase();
    if (p === 'localhost.run') opts.tunnelProvider = 'ssh';
    else if (p === 'cloudflared' || p === 'ssh') opts.tunnelProvider = p;
    else fail('--tunnel-provider 只支持 cloudflared 或 ssh');
    opts.tunnel = true;
  }
  if (opts.tunnelCmd !== null) {
    opts.tunnelCmd = String(opts.tunnelCmd).trim();
    if (!opts.tunnelCmd) fail('--tunnel-cmd 不能为空');
    if (opts.tunnelProvider !== null) fail('--tunnel-cmd 不能与 --tunnel-provider 同时使用');
    opts.tunnel = true;
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));

if (opts.help) { printHelp(); process.exit(0); }
if (opts.version) { console.log(APP.version); process.exit(0); }

const nodeMajor = Number(process.versions.node.split('.')[0]);
if (nodeMajor < 18) {
  console.error('需要 Node.js 18 或更高版本，当前为 ' + process.versions.node);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// 运行状态
// ---------------------------------------------------------------------------
let actualPort = opts.port;
let storageDir = '';
let filesDir = '';

/** 在线设备：id -> { id, name, res, joinedAt } */
const clients = new Map();
/** 文件记录：id -> { id, name, size, senderId, senderName, targetId, targetName, createdAt, savedBy: Map, storedPath } */
const files = new Map();

const MAX_FILE_SIZE = Number(process.env.LOCALPORTER_MAX_SIZE) > 0 ? Number(process.env.LOCALPORTER_MAX_SIZE) : 0;

/** 本机管理凭据：只有带 ?host=<hostKey> 打开过页面、拿到 HttpOnly Cookie 的本机浏览器才是“主机” */
const hostKey = crypto.randomBytes(18).toString('base64url');
const HOST_COOKIE = 'lp_host';

// ---------------------------------------------------------------------------
// 工具函数
// ---------------------------------------------------------------------------
function stamp() {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false });
}
function log(msg) {
  console.log('  [' + stamp() + '] ' + msg);
}
function fmtSize(bytes) {
  if (!Number.isFinite(bytes)) return '-';
  if (bytes < 1024) return bytes + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)) + ' ' + units[i];
}
function truncateCodepoints(str, max) {
  const chars = Array.from(str);
  if (chars.length <= max) return str;
  return chars.slice(0, max).join('');
}

/** 清理显示昵称：去控制字符、压缩空白、限制长度 */
function cleanName(raw) {
  let s = String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  s = truncateCodepoints(s, 24);
  return s || '访客';
}

/** 清理文件名：去掉目录部分、控制字符与首部点号，保留扩展名截断 */
function cleanFileName(raw) {
  let s = String(raw ?? '');
  s = s.split(/[\\/]/).pop() || '';
  s = s.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  s = s.replace(/^\.+/, '').trim();
  if (!s) return '未命名文件';
  const MAX = 160;
  const chars = Array.from(s);
  if (chars.length > MAX) {
    const dot = s.lastIndexOf('.');
    const ext = dot > 0 && chars.length - Array.from(s.slice(0, dot)).length <= 12 ? s.slice(dot) : '';
    const extLen = Array.from(ext).length;
    s = chars.slice(0, MAX - extLen).join('') + ext;
  }
  return s;
}

/** RFC 6266 / RFC 5987：同时给出 ASCII 回退名与 UTF-8 文件名，兼容中文与特殊字符 */
function contentDisposition(name) {
  let fallback = name.replace(/[^\x20-\x7e]/g, '').replace(/["\\%;]/g, '_').replace(/\s+/g, ' ').trim();
  if (!/[A-Za-z0-9]/.test(fallback.replace(/\.[A-Za-z0-9]{1,10}$/, ''))) {
    // 纯中文名去掉非 ASCII 字符后只剩扩展名或点号，兜底为 file 或 file.扩展名
    const ext = /\.[A-Za-z0-9]{1,10}$/.exec(name);
    fallback = 'file' + (ext ? ext[0] : '');
  }
  fallback = fallback.slice(0, 120) || 'file';
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return 'attachment; filename="' + fallback + '"; filename*=UTF-8\'\'' + encoded;
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  try { return crypto.timingSafeEqual(ba, bb); } catch { return false; }
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    if (!k) continue;
    let v = part.slice(idx + 1).trim();
    try { v = decodeURIComponent(v); } catch { /* 保留原值 */ }
    out[k] = v;
  }
  return out;
}

/** 请求是否经过反向代理 / 隧道（cloudflared 等会附加这些头） */
function isProxied(req) {
  return Boolean(
    req.headers['cf-connecting-ip'] || req.headers['cf-ray'] || req.headers['cf-visitor'] ||
    req.headers['x-forwarded-for'] || req.headers['forwarded']
  );
}

function isLoopbackIp(ip) {
  const a = String(ip || '');
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1' || a.startsWith('127.');
}

function remoteIp(req) {
  let a = req.socket.remoteAddress || '';
  if (a.startsWith('::ffff:')) a = a.slice(7);
  return a;
}

function isLoopback(req) {
  return isLoopbackIp(req.socket.remoteAddress || '');
}

/**
 * 是否为“主机本人”：本机回环连接 + 未被代理 + 持有带凭据的 Cookie。
 * 通过隧道（cloudflared / ssh -R 等）进来的访客虽然也可能来自 127.0.0.1，但没有本机 Cookie，因此不会被当成主机。
 */
function isHostRequest(req) {
  if (isProxied(req) || !isLoopback(req)) return false;
  const cookies = parseCookies(req);
  return safeEqual(cookies[HOST_COOKIE] || '', hostKey);
}

function lanUrls(port) {
  const ips = new Set();
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal) ips.add(a.address);
    }
  }
  const rank = (ip) =>
    ip.startsWith('192.168.') ? 0 :
    ip.startsWith('10.') ? 1 :
    /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3;
  return [...ips].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).map((ip) => 'http://' + ip + ':' + port);
}

function json(res, status, body) {
  if (res.headersSent) { try { res.end(); } catch {} return; }
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': data.length,
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

// ---------------------------------------------------------------------------
// SSE 广播
// ---------------------------------------------------------------------------
function sseSend(res, event, data) {
  if (!res || res.writableEnded || res.destroyed) return;
  try {
    res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
  } catch { /* 忽略单个连接写入失败 */ }
}

function listClients() {
  return [...clients.values()].map((c) => ({ id: c.id, name: c.name, joinedAt: c.joinedAt }));
}

function publicFile(f) {
  return {
    id: f.id,
    name: f.name,
    size: f.size,
    senderId: f.senderId,
    senderName: f.senderName,
    targetId: f.targetId,
    targetName: f.targetName,
    createdAt: f.createdAt,
    savedBy: [...f.savedBy.values()],
  };
}

/** 文件对某设备是否可见：发送者、指定接收者，或所有人（广播文件） */
function isVisibleTo(file, clientId) {
  return file.senderId === clientId || file.targetId === null || file.targetId === clientId;
}

function broadcast(event, data, filter) {
  for (const c of clients.values()) {
    if (filter && !filter(c)) continue;
    sseSend(c.res, event, data);
  }
}

function broadcastPresence() {
  broadcast('presence', { clients: listClients() });
}

function filesFor(clientId) {
  return [...files.values()]
    .filter((f) => isVisibleTo(f, clientId))
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(publicFile);
}

// ---------------------------------------------------------------------------
// 公网隧道
// ---------------------------------------------------------------------------
const TUNNEL_PROVIDERS = opts.tunnelCmd ? ['custom'] : ['cloudflared', 'ssh'];
const TUNNEL_TIMEOUT_MS = Math.max(2000, Number(process.env.LOCALPORTER_TUNNEL_TIMEOUT_MS) || 60000);
const TUNNEL_PROBE = process.env.LOCALPORTER_TUNNEL_PROBE !== '0';
const PROVIDER_LABEL = { cloudflared: 'Cloudflare 隧道', ssh: 'SSH 隧道（localhost.run）', cmd: '自定义隧道' };

let tunnel = { status: 'off', provider: null, url: null, error: null };
let tunnelChild = null;
let tunnelTimer = null;
let tunnelRunId = 0;
let tunnelAbort = null;

function publicTunnel() {
  return { status: tunnel.status, provider: tunnel.provider, url: tunnel.url, error: tunnel.error };
}

function clearTunnelTimer() {
  if (tunnelTimer) { clearTimeout(tunnelTimer); tunnelTimer = null; }
}

function abortTunnelProbe() {
  if (tunnelAbort) { try { tunnelAbort.abort(); } catch {} tunnelAbort = null; }
}

function killTunnelChild(sync) {
  const child = tunnelChild;
  tunnelChild = null;
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    // 自定义隧道命令经 cmd 启动，必须用 taskkill /T 结束整棵进程树；
    // 若先把 cmd 本身杀掉，孙进程会变成孤儿继续占用管道与进程资源。
    try {
      if (sync) {
        spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 2000 });
        try { child.kill(); } catch { /* 已退出 */ }
        return;
      }
      const tk = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      tk.on('error', () => { try { child.kill(); } catch { /* 已退出 */ } });
      tk.on('exit', () => { try { if (child.exitCode === null) child.kill(); } catch { /* 已退出 */ } });
      return;
    } catch { /* 继续用 kill 兜底 */ }
  } else {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* 可能不是进程组 */ }
  }
  try { child.kill(); } catch { /* 进程可能已退出 */ }
}

function registerTunnelFailure(runId, message) {
  if (runId !== tunnelRunId) return;
  tunnelRunId++;
  clearTunnelTimer();
  abortTunnelProbe();
  tunnelChild = null;
  tunnel = { status: 'error', provider: tunnel.provider, url: null, error: message };
  broadcast('tunnel', publicTunnel());
  log('[隧道] 建立失败：' + message);
}

function stopTunnel(silent, reason) {
  tunnelRunId++;
  clearTunnelTimer();
  abortTunnelProbe();
  killTunnelChild();
  const wasActive = tunnel.status !== 'off';
  tunnel = { status: 'off', provider: null, url: null, error: null };
  if (!silent) {
    if (wasActive && reason) log('[隧道] 已关闭（' + reason + '）');
    broadcast('tunnel', publicTunnel());
  }
}

function startTunnel(requestedProvider) {
  if (tunnel.status === 'starting' || tunnel.status === 'ready') return publicTunnel();

  let kind;
  if (opts.tunnelCmd) kind = 'cmd';
  else {
    const p = requestedProvider || opts.tunnelProvider || 'cloudflared';
    kind = (p === 'ssh' || p === 'localhost.run') ? 'ssh' : (p === 'cloudflared' ? 'cloudflared' : null);
    if (!kind) {
      tunnel = { status: 'error', provider: null, url: null, error: '未知的隧道方式：' + String(p) };
      broadcast('tunnel', publicTunnel());
      return publicTunnel();
    }
  }

  const runId = ++tunnelRunId;
  clearTunnelTimer();
  abortTunnelProbe();
  tunnel = { status: 'starting', provider: kind, url: null, error: null };
  broadcast('tunnel', publicTunnel());

  let child = null;
  try {
    if (kind === 'cmd') {
      const cmd = String(opts.tunnelCmd).replaceAll('{port}', String(actualPort)).replaceAll('{url}', 'http://127.0.0.1:' + actualPort);
      const isWin = process.platform === 'win32';
      child = spawn(cmd, {
        shell: true, cwd: __dirname, detached: !isWin, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
        env: { ...process.env, LOCALPORTER_PORT: String(actualPort) },
      });
    } else if (kind === 'ssh') {
      const ssh = findSsh();
      if (!ssh) {
        registerTunnelFailure(runId, '未找到 ssh 命令。Windows 10/11 可在“设置 → 应用 → 可选功能”中安装 OpenSSH 客户端，或改用 Cloudflare 隧道。');
        return publicTunnel();
      }
      const devNull = process.platform === 'win32' ? 'NUL' : '/dev/null';
      const args = [
        '-T',
        '-o', 'StrictHostKeyChecking=accept-new',
        '-o', 'UserKnownHostsFile=' + devNull,
        '-o', 'ConnectTimeout=15',
        '-o', 'ServerAliveInterval=20',
        '-o', 'ServerAliveCountMax=3',
        '-o', 'ExitOnForwardFailure=yes',
        '-o', 'LogLevel=ERROR',
        '-R', '80:127.0.0.1:' + actualPort,
        'nokey@localhost.run',
      ];
      child = spawn(ssh, args, { cwd: __dirname, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } else {
      const bin = findCloudflared(opts.cloudflared, __dirname);
      if (!bin) {
        registerTunnelFailure(runId, opts.cloudflared
          ? ('找不到指定的 cloudflared：' + opts.cloudflared)
          : '未找到 cloudflared。请把 cloudflared.exe 放到程序目录的 bin 文件夹（或加入 PATH），也可以改用 SSH 隧道。');
        return publicTunnel();
      }
      child = spawn(bin, ['tunnel', '--url', 'http://localhost:' + actualPort, '--no-autoupdate'], {
        cwd: __dirname, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      });
    }
  } catch (err) {
    registerTunnelFailure(runId, '无法启动隧道程序：' + (err && err.message ? err.message : String(err)));
    return publicTunnel();
  }

  tunnelChild = child;
  log('[隧道] 正在通过 ' + (PROVIDER_LABEL[kind] || kind) + ' 建立公网隧道…');

  let output = '';
  let candidate = null;
  let activeUrl = null;
  let probing = false;

  const markReady = (url) => {
    if (tunnelRunId !== runId) return;
    const wasReady = tunnel.status === 'ready' && Boolean(tunnel.url);
    activeUrl = url;
    clearTunnelTimer();
    tunnel = { status: 'ready', provider: kind, url: url, error: null };
    broadcast('tunnel', publicTunnel());
    if (!wasReady) {
      log('[隧道] 公网地址已就绪：' + url);
      console.log('           把这个地址发给对方，任何网络下用浏览器打开即可');
    } else {
      log('[隧道] 公网地址已更新：' + url);
    }
  };

  const probeLoop = async (target) => {
    while (tunnelRunId === runId && candidate === target && activeUrl !== target) {
      try {
        const ctrl = new AbortController();
        tunnelAbort = ctrl;
        const timer = setTimeout(() => ctrl.abort(), 8000);
        const r = await fetch(target + '/api/info', { signal: ctrl.signal, cache: 'no-store', redirect: 'manual' });
        clearTimeout(timer);
        if (r.ok) {
          const data = await r.json().catch(() => null);
          if (data && data.app === APP.name) { markReady(target); return; }
        }
      } catch { /* 隧道可能仍在建立，稍后重试 */ }
      await new Promise((r) => setTimeout(r, 1500));
    }
  };

  const tryCandidate = () => {
    if (tunnelRunId !== runId || probing) return;
    const target = candidate;
    if (!target || target === activeUrl) return;
    if (!TUNNEL_PROBE) { markReady(target); return; }
    probing = true;
    probeLoop(target).catch(() => {}).finally(() => {
      probing = false;
      if (tunnelRunId === runId && candidate && candidate !== activeUrl) tryCandidate();
    });
  };

  const onData = (chunk) => {
    if (tunnelRunId !== runId) return;
    output += chunk;
    if (output.length > 300000) output = output.slice(-150000);
    const found = extractTunnelUrl(output, kind);
    if (found && found !== candidate) {
      candidate = found;
      tryCandidate();
    }
  };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);

  child.on('error', (err) => {
    if (tunnelRunId !== runId) return;
    registerTunnelFailure(runId, '无法启动隧道程序：' + (err && err.message ? err.message : String(err)));
  });

  child.on('exit', (code, signal) => {
    if (tunnelRunId !== runId) return;
    tunnelRunId++;
    clearTunnelTimer();
    abortTunnelProbe();
    tunnelChild = null;
    const why = signal ? ('信号 ' + signal) : ('退出码 ' + code);
    tunnel = {
      status: 'error', provider: kind, url: null,
      error: '隧道进程已退出（' + why + '），公网地址已失效。请重试或改用其他隧道方式。',
    };
    broadcast('tunnel', publicTunnel());
    log('[隧道] 隧道进程已退出（' + why + '）');
  });

  tunnelTimer = setTimeout(() => {
    if (tunnelRunId !== runId || activeUrl) return;
    let msg;
    if (candidate) {
      msg = '已获取公网地址，但无法从本机通过公网访问它（可能是代理、TUN 或防火墙拦截了隧道连接）。';
    } else {
      msg = '建立隧道超时（' + Math.round(TUNNEL_TIMEOUT_MS / 1000) + ' 秒内未获取到公网地址）。';
    }
    if (kind === 'cloudflared') msg += '如果是 Clash 等 TUN 代理环境，建议改用 SSH 隧道再试。';
    else msg += '请检查网络后重试。';
    killTunnelChild();
    registerTunnelFailure(runId, msg);
  }, TUNNEL_TIMEOUT_MS);

  return publicTunnel();
}

// ---------------------------------------------------------------------------
// 局域网设备名解析（反向 DNS → Windows NetBIOS）
// ---------------------------------------------------------------------------
const lanNameCache = new Map(); // ip -> { name, at }
const LAN_NAME_TTL = 10 * 60 * 1000;

function resolveLanDeviceName(ip) {
  const cached = lanNameCache.get(ip);
  if (cached && Date.now() - cached.at < LAN_NAME_TTL) return Promise.resolve(cached.name);
  return (async () => {
    let name = await reverseDnsName(ip);
    if (!name) name = await netbiosName(ip);
    lanNameCache.set(ip, { name: name || '', at: Date.now() });
    return name || '';
  })();
}

// ---------------------------------------------------------------------------
// API：事件流
// ---------------------------------------------------------------------------
function handleEvents(req, res, url) {
  const id = url.searchParams.get('clientId') || '';
  const auto = url.searchParams.get('auto') === '1';
  const hostClient = isHostRequest(req);
  let name = cleanName(url.searchParams.get('name'));
  // 主机页面自动使用本机系统计算机名（用户手动设置过名称时客户端会传 auto=0）
  if (auto && hostClient) name = cleanName(localSystemName());
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) {
    return json(res, 400, { error: '无效的设备标识' });
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  if (req.socket && !req.socket.destroyed) req.socket.setNoDelay(true);
  res.write('retry: 1500\n\n');

  const isNew = !clients.has(id);
  const client = { id, name, res, auto, joinedAt: clients.get(id)?.joinedAt || Date.now() };
  const previous = clients.get(id);
  clients.set(id, client);
  if (previous && previous !== client) {
    // 同一设备标识在别处连上（如复制了标签页）：通知旧连接让出身份，再关闭它
    sseSend(previous.res, 'replaced', {});
    try { previous.res.end(); } catch { /* 旧连接可能已断开 */ }
  }

  sseSend(res, 'welcome', { you: { id, name }, clients: listClients(), files: filesFor(id), tunnel: publicTunnel() });
  broadcastPresence();
  if (isNew) log(name + ' 已加入');

  // 局域网设备的自动命名：尝试反向 DNS / NetBIOS 获取系统计算机名；
  // 隧道访客来自回环地址（或带代理头），无法通过 IP 反查，保持客户端提供的名称。
  if (auto && !hostClient && !isProxied(req)) {
    const ip = remoteIp(req);
    if (ip && !isLoopbackIp(ip)) {
      resolveLanDeviceName(ip).then((found) => {
        if (!found || clients.get(id) !== client || !client.auto) return;
        if (found === client.name) return;
        client.name = found;
        sseSend(res, 'name', { name: found });
        broadcastPresence();
        log('[设备名] ' + ip + ' → ' + found);
      }).catch(() => {});
    }
  }

  const ping = setInterval(() => {
    if (res.writableEnded || res.destroyed) return;
    try { res.write(': ping\n\n'); } catch { /* 忽略 */ }
  }, 15000);
  if (ping.unref) ping.unref();

  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(ping);
    if (clients.get(id) === client) {
      clients.delete(id);
      log(name + ' 已离开');
      broadcastPresence();
    }
  };
  req.on('close', cleanup);
  res.on('error', cleanup);
  res.on('close', cleanup);
}

// ---------------------------------------------------------------------------
// API：上传
// ---------------------------------------------------------------------------
async function handleUpload(req, res, url) {
  const senderId = String(req.headers['x-client-id'] || '');
  const sender = clients.get(senderId);
  if (!sender) {
    req.resume();
    return json(res, 401, { error: '尚未连接到服务，请刷新页面后重试' });
  }

  const name = cleanFileName(url.searchParams.get('name'));
  const targetId = url.searchParams.get('target') || null;
  let targetName = null;
  if (targetId) {
    if (targetId === senderId) {
      req.resume();
      return json(res, 400, { error: '不能发送给自己' });
    }
    const target = clients.get(targetId);
    if (!target) {
      req.resume();
      return json(res, 400, { error: '对方已离线，无法发送给 TA' });
    }
    targetName = target.name;
  }

  const declared = Number(req.headers['content-length']);
  if (!Number.isSafeInteger(declared) || declared < 0) {
    req.resume();
    return json(res, 411, { error: '缺少 Content-Length' });
  }
  if (MAX_FILE_SIZE && declared > MAX_FILE_SIZE) {
    req.resume();
    return json(res, 413, { error: '文件超过大小限制（上限 ' + fmtSize(MAX_FILE_SIZE) + '）' });
  }

  const id = crypto.randomBytes(12).toString('hex');
  const partPath = path.join(filesDir, id + '.part');
  const finalPath = path.join(filesDir, id);

  let received = 0;
  const limiter = new Transform({
    transform(chunk, _enc, cb) {
      received += chunk.length;
      if (received > declared) {
        const err = new Error('实际内容超过声明的文件大小');
        err.status = 413;
        cb(err);
      } else {
        cb(null, chunk);
      }
    },
  });
  const ws = fs.createWriteStream(partPath);

  try {
    await new Promise((resolve, reject) => {
      pipeline(req, limiter, ws, (err) => (err ? reject(err) : resolve()));
    });
    if (received !== declared) {
      const err = new Error('文件不完整');
      err.status = 400;
      throw err;
    }
  } catch (err) {
    ws.destroy();
    await fsp.rm(partPath, { force: true }).catch(() => {});
    if (!res.headersSent && !res.destroyed) {
      json(res, err.status || 400, { error: err.status ? err.message : '传输中断，文件未完整上传' });
    }
    return;
  }

  try {
    await fsp.rename(partPath, finalPath);
  } catch (err) {
    await fsp.rm(partPath, { force: true }).catch(() => {});
    return json(res, 500, { error: '写入磁盘失败：' + err.message });
  }

  const file = {
    id,
    name,
    size: declared,
    senderId,
    senderName: sender.name,
    targetId,
    targetName,
    createdAt: Date.now(),
    savedBy: new Map(),
    storedPath: finalPath,
  };
  files.set(id, file);
  const pub = publicFile(file);
  broadcast('file-added', pub, (c) => isVisibleTo(file, c.id));
  log('[上传] ' + sender.name + ' → ' + (targetName || '所有人') + ' · ' + name + ' (' + fmtSize(declared) + ')');
  json(res, 201, pub);
}

// ---------------------------------------------------------------------------
// API：下载 / 撤回
// ---------------------------------------------------------------------------
async function handleDownload(req, res, url, id) {
  const file = files.get(id);
  if (!file) return json(res, 404, { error: '文件不存在或已被撤回' });

  const clientId = url.searchParams.get('client') || '';
  if (!isVisibleTo(file, clientId)) return json(res, 403, { error: '无权访问该文件' });

  let stat;
  try {
    stat = await fsp.stat(file.storedPath);
  } catch {
    return json(res, 404, { error: '文件已不存在' });
  }

  const headers = {
    'Content-Type': 'application/octet-stream',
    'Content-Length': stat.size,
    'Content-Disposition': contentDisposition(file.name),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };

  // 记录“谁保存了文件”，让发送方看到送达状态
  const downloader = clientId ? clients.get(clientId) : null;
  if (downloader && clientId !== file.senderId) {
    const existed = file.savedBy.has(clientId);
    file.savedBy.set(clientId, { clientId, name: downloader.name, at: Date.now() });
    if (!existed) {
      const pub = publicFile(file);
      broadcast('file-updated', pub, (c) => isVisibleTo(file, c.id));
      log('[下载] ' + downloader.name + ' 保存了 ' + file.senderName + ' 的 ' + file.name);
    }
  }

  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();

  const stream = fs.createReadStream(file.storedPath);
  stream.on('error', () => { try { res.destroy(); } catch {} });
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

async function handleDelete(req, res, id) {
  const file = files.get(id);
  if (!file) return json(res, 404, { error: '文件不存在或已被撤回' });
  const clientId = String(req.headers['x-client-id'] || '');
  if (clientId !== file.senderId) return json(res, 403, { error: '只能撤回自己发送的文件' });

  files.delete(id);
  await fsp.rm(file.storedPath, { force: true }).catch(() => {});
  broadcast('file-removed', { id }, (c) => isVisibleTo(file, c.id));
  log('[撤回] ' + file.senderName + ' 撤回了 ' + file.name);
  json(res, 200, { ok: true });
}

// ---------------------------------------------------------------------------
// API：信息 / 隧道管理 / 停止服务 / 静态文件
// ---------------------------------------------------------------------------
function handleInfo(req, res) {
  json(res, 200, {
    app: APP.name,
    version: APP.version,
    hostname: os.hostname(),
    port: actualPort,
    urls: lanUrls(actualPort),
    isHost: isHostRequest(req),
    viaTunnel: isProxied(req) || (isLoopback(req) && !isHostRequest(req)),
    tunnel: publicTunnel(),
    tunnelProviders: TUNNEL_PROVIDERS,
  });
}

const STATIC = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/favicon.svg', ['favicon.svg', 'image/svg+xml']],
]);

async function serveStatic(res, pathname) {
  const entry = STATIC.get(pathname);
  if (!entry) return false;
  try {
    const data = await fsp.readFile(path.join(PUBLIC_DIR, entry[0]));
    res.writeHead(200, {
      'Content-Type': entry[1],
      'Content-Length': data.length,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(data);
    return true;
  } catch (err) {
    json(res, 500, { error: '读取静态文件失败：' + err.message });
    return true;
  }
}

// ---------------------------------------------------------------------------
// HTTP 服务
// ---------------------------------------------------------------------------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;
    const method = req.method || 'GET';

    // 本机管理入口：/（任意页面）?host=<凭据> → 写入 HttpOnly Cookie 后跳转到不带参数的地址
    if ((method === 'GET' || method === 'HEAD') && url.searchParams.has('host')) {
      const given = url.searchParams.get('host') || '';
      if (safeEqual(given, hostKey)) {
        url.searchParams.delete('host');
        const qs = url.searchParams.toString();
        res.writeHead(302, {
          'Set-Cookie': HOST_COOKIE + '=' + hostKey + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000',
          'Location': pathname + (qs ? '?' + qs : ''),
          'Cache-Control': 'no-store',
        });
        return res.end();
      }
      // 凭据不正确：忽略该参数，按普通访客处理
    }

    if (method === 'GET' || method === 'HEAD') {
      if (pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
      if (STATIC.has(pathname)) return await serveStatic(res, pathname);
    }
    if (pathname === '/api/info' && method === 'GET') return handleInfo(req, res);
    if (pathname === '/api/events' && method === 'GET') return handleEvents(req, res, url);
    if (pathname === '/api/files' && method === 'POST') return await handleUpload(req, res, url);

    let m = pathname.match(/^\/api\/files\/([a-f0-9]{24})\/download$/);
    if (m && (method === 'GET' || method === 'HEAD')) return await handleDownload(req, res, url, m[1]);

    m = pathname.match(/^\/api\/files\/([a-f0-9]{24})$/);
    if (m && method === 'DELETE') return await handleDelete(req, res, m[1]);

    if (pathname === '/api/tunnel' && method === 'POST') {
      if (!isHostRequest(req)) return json(res, 403, { error: '只能在本机主机页面管理隧道' });
      req.resume();
      const provider = (url.searchParams.get('provider') || '').toLowerCase();
      if (!opts.tunnelCmd && provider && provider !== 'cloudflared' && provider !== 'ssh') {
        return json(res, 400, { error: '未知的隧道方式' });
      }
      return json(res, 200, { tunnel: startTunnel(provider || undefined) });
    }
    if (pathname === '/api/tunnel' && method === 'DELETE') {
      if (!isHostRequest(req)) return json(res, 403, { error: '只能在本机主机页面管理隧道' });
      req.resume();
      stopTunnel(false, '页面关闭了隧道');
      return json(res, 200, { tunnel: publicTunnel() });
    }

    if (pathname === '/api/shutdown' && method === 'POST') {
      if (!isHostRequest(req)) return json(res, 403, { error: '只能在本机主机页面停止服务' });
      json(res, 200, { ok: true });
      setImmediate(() => shutdown('收到停止请求，服务已关闭'));
      return;
    }

    if (pathname.startsWith('/api/')) return json(res, 404, { error: '接口不存在' });
    return json(res, 404, { error: '页面不存在' });
  } catch (err) {
    console.error('  [错误]', err);
    if (!res.headersSent) json(res, 500, { error: '服务器内部错误' });
    else { try { res.destroy(); } catch {} }
  }
});

// 允许超大文件长时间上传；SSE 长连接不受影响
server.requestTimeout = 0;
server.timeout = 0;
server.headersTimeout = 60000;
server.keepAliveTimeout = 65000;

// ---------------------------------------------------------------------------
// 启动与退出
// ---------------------------------------------------------------------------
function listenWithFallback(startPort, host, attempts = 30) {
  return new Promise((resolve, reject) => {
    if (startPort === 0) {
      // 端口 0：由系统分配空闲端口，不重试
      const onError = (err) => reject(err);
      server.once('error', onError);
      server.once('listening', () => { server.off('error', onError); resolve(server.address().port); });
      server.listen(0, host);
      return;
    }
    const tryPort = (port, left) => {
      const onError = (err) => {
        server.off('listening', onListening);
        if (err && err.code === 'EADDRINUSE' && left > 0) {
          tryPort(port + 1, left - 1);
        } else {
          reject(err);
        }
      };
      const onListening = () => {
        server.off('error', onError);
        resolve(server.address().port);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    };
    tryPort(startPort, attempts);
  });
}

function openBrowser(url) {
  try {
    let child;
    if (process.platform === 'win32') {
      child = spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore', detached: true, windowsHide: true });
    } else if (process.platform === 'darwin') {
      child = spawn('open', [url], { stdio: 'ignore', detached: true });
    } else {
      child = spawn('xdg-open', [url], { stdio: 'ignore', detached: true });
    }
    child.on('error', () => {});
    child.unref();
  } catch { /* 打不开浏览器不影响服务 */ }
}

let shuttingDown = false;
function shutdown(reason, code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (reason) console.log('\n  ' + reason);
  tunnelRunId++;
  clearTunnelTimer();
  abortTunnelProbe();
  killTunnelChild(true);
  for (const c of clients.values()) { try { c.res.end(); } catch {} }
  clients.clear();
  try { server.close(); } catch {}
  try { if (typeof server.closeAllConnections === 'function') server.closeAllConnections(); } catch {}
  try {
    if (storageDir) fs.rmSync(storageDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
  } catch { /* 临时目录由系统兜底清理 */ }
  process.exit(code);
}

async function main() {
  // 每次运行使用独立的临时暂存目录，退出时自动清空
  storageDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'localporter-'));
  filesDir = path.join(storageDir, 'files');
  await fsp.mkdir(filesDir, { recursive: true });

  try {
    actualPort = await listenWithFallback(opts.port, '0.0.0.0');
  } catch (err) {
    console.error('无法启动服务：' + (err && err.message ? err.message : err));
    try { fs.rmSync(storageDir, { recursive: true, force: true }); } catch {}
    process.exit(1);
  }

  const localUrl = 'http://localhost:' + actualPort + '/?host=' + hostKey;
  const urls = lanUrls(actualPort);

  console.log('');
  console.log('  ' + APP.name + ' · 局域网 / 公网隧道的文件互传  v' + APP.version);
  console.log('  ────────────────────────────────────────────');
  console.log('  本机打开      ' + localUrl);
  if (urls.length) {
    console.log('  让对方打开    ' + urls[0]);
    for (const extra of urls.slice(1)) console.log('  其他网卡      ' + extra);
  } else {
    console.log('  让对方打开    （未检测到局域网地址，请检查 Wi-Fi 或网线连接）');
  }
  console.log('  暂存目录      ' + storageDir);
  console.log('');
  console.log('  同一局域网内的电脑或手机，用浏览器打开“让对方打开”的地址即可互传文件。');
  console.log('  对方不在同一网段？可在主机页面点“开启隧道”生成公网地址（或启动时加 --tunnel）。');
  console.log('  “本机打开”链接含管理凭据，仅在本机有效，请勿把带 ?host= 的地址发给对方。');
  console.log('  第一次启动若出现 Windows 防火墙弹窗，请勾选“专用网络”并点击“允许访问”。');
  console.log('  按 Ctrl+C 停止服务，暂存文件会自动清空。');
  console.log('');

  if (opts.tunnel) startTunnel(opts.tunnelProvider || undefined);
  if (opts.open) setTimeout(() => openBrowser(localUrl), 150);
}

process.on('SIGINT', () => shutdown('服务已停止，暂存文件已清空'));
process.on('SIGTERM', () => shutdown('服务已停止，暂存文件已清空'));
process.on('uncaughtException', (err) => {
  console.error('  [未捕获异常]', err);
});
process.on('unhandledRejection', (err) => {
  console.error('  [未处理的 Promise 异常]', err);
});

main();
