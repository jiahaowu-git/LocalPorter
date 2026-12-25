import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractTunnelUrl } from '../lib/tunnel.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeoutMs = 9000, interval = 70) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('waitFor 超时');
    await sleep(interval);
  }
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function readPid(pidFile) {
  try {
    const n = Number(fs.readFileSync(pidFile, 'utf8').trim());
    return Number.isInteger(n) && n > 0 ? n : 0;
  } catch { return 0; }
}

function startServer(extraArgs = ['--port', '0'], env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['server.js', '--no-open', ...extraArgs], {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let ready = false;
    const timer = setTimeout(() => { child.kill(); reject(new Error('服务器启动超时：\n' + out)); }, 10000);
    const onData = (chunk) => {
      out += chunk;
      if (ready) return;
      const urlMatch = out.match(/本机打开\s+(http:\/\/localhost:(\d+)\/\?host=([A-Za-z0-9_-]+))\s*\r?\n/);
      const dirMatch = out.match(/暂存目录\s+([^\r\n]+)\r?\n/);
      if (urlMatch && dirMatch) {
        ready = true;
        clearTimeout(timer);
        const port = Number(urlMatch[2]);
        const token = urlMatch[3];
        const exitPromise = new Promise((res) => child.once('exit', (code) => res(code)));
        resolve({
          child, port, url: 'http://127.0.0.1:' + port, token, cookie: 'lp_host=' + token,
          storageDir: dirMatch[1].trim(), exitPromise, output: () => out,
        });
      }
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => {
      if (!ready) { clearTimeout(timer); reject(new Error('服务器提前退出（code=' + code + '）：\n' + out)); }
    });
  });
}

async function stopServer(srv) {
  if (srv.child.exitCode !== null) return srv.child.exitCode;
  const response = await fetch(srv.url + '/api/shutdown', { method: 'POST', headers: { cookie: srv.cookie } });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  const code = await Promise.race([srv.exitPromise, sleep(5000).then(() => 'timeout')]);
  if (code === 'timeout') { srv.child.kill(); throw new Error('停止服务超时'); }
  return code;
}

async function getInfo(srv, headers = { cookie: srv.cookie }) {
  const r = await fetch(srv.url + '/api/info', { headers });
  assert.equal(r.status, 200);
  return r.json();
}

// ===========================================================================
// 单元测试：公网地址解析
// ===========================================================================
test('extractTunnelUrl：cloudflared 输出（含 api.trycloudflare.com 干扰）', () => {
  const sample = [
    'INF Requesting new quick Tunnel on trycloudflare.com...',
    'INF requesting tunnel endpoint https://api.trycloudflare.com/tunnel',
    '+--------------------------------------------------------------------------------------------+',
    '|  Your quick Tunnel has been created! Visit it at (it may take some time to be reachable):  |',
    '|  https://demo-quick-tunnel-abc123.trycloudflare.com                        |',
    '+--------------------------------------------------------------------------------------------+',
  ].join('\n');
  assert.equal(extractTunnelUrl(sample, 'cloudflared'), 'https://demo-quick-tunnel-abc123.trycloudflare.com');
  assert.equal(extractTunnelUrl('only https://api.trycloudflare.com/tunnel here', 'cloudflared'), null);
  assert.equal(extractTunnelUrl('', 'cloudflared'), null);
});

test('extractTunnelUrl：SSH（localhost.run）输出含 ANSI 转义与文档链接', () => {
  const sample = [
    '\x1b[32mWelcome to localhost.run!\x1b[0m',
    'More details at https://localhost.run/docs/custom-domains',
    '** your connection id is 1.2.3.4:51450 **',
    '\x1b[7m  \x1b[0m\x1b[7m  \x1b[0m',
    'https://demo-tunnel-id123.app.lhr.life',
    'For a custom domain plan visit https://admin.localhost.run/',
    'The free tier is busy, so demo-tunnel-id123.app.lhr.life is being slowed',
  ].join('\n');
  assert.equal(extractTunnelUrl(sample, 'ssh'), 'https://demo-tunnel-id123.app.lhr.life');
  assert.equal(extractTunnelUrl('no address yet', 'ssh'), null);
  // 老式短域名也支持
  assert.equal(extractTunnelUrl('https://abc123.lhr.life', 'ssh'), 'https://abc123.lhr.life');
});

test('extractTunnelUrl：自定义命令通用解析（忽略本机 / 文档链接，优先 https，取最后一个）', () => {
  const ngrok = [
    'Session Status                online',
    'Web Interface                 http://127.0.0.1:4040',
    'Forwarding                    https://ab12-34-56.ngrok-free.app -> http://localhost:8787',
    'Docs: https://ngrok.com/docs',
  ].join('\n');
  assert.equal(extractTunnelUrl(ngrok, 'cmd'), 'https://ab12-34-56.ngrok-free.app');
  assert.equal(extractTunnelUrl('Local: http://localhost:8787\nTunnel: http://127.0.0.1:9000\nSee https://github.com/x', 'cmd'), null);
  assert.equal(extractTunnelUrl('first https://a.example.com then https://b.example.com/path ready', 'cmd'), 'https://b.example.com/path');
});

// ===========================================================================
// 集成测试：自定义隧道命令生命周期
// ===========================================================================
test('自定义隧道：自动启动、就绪、关闭、重启、子进程清理与代理隔离', async () => {
  const pidFile = path.join(os.tmpdir(), 'lp-fake-tunnel-' + process.pid + '-' + Date.now() + '.pid');
  const srv = await startServer(
    ['--port', '0', '--tunnel-cmd', 'node fixtures/fake-tunnel.mjs {port}'],
    { FAKE_TUNNEL_PIDFILE: pidFile, LOCALPORTER_TUNNEL_PROBE: '0', LOCALPORTER_TUNNEL_TIMEOUT_MS: '8000' }
  );
  try {
    const initial = await getInfo(srv);
    assert.deepEqual(initial.tunnelProviders, ['custom']);
    assert.equal(initial.isHost, true);

    // --tunnel-cmd 会随启动自动开启隧道
    const ready = await waitFor(async () => { const d = await getInfo(srv); return d.tunnel.status === 'ready' ? d : null; });
    assert.equal(ready.tunnel.url, 'https://demo-fake-tunnel-123.trycloudflare.com');
    assert.equal(ready.tunnel.provider, 'cmd');
    assert.equal(ready.tunnel.error, null);
    const pid1 = await waitFor(() => readPid(pidFile));
    assert.ok(alive(pid1), '伪隧道进程应在运行');
    assert.match(srv.output(), /\[隧道\] 公网地址已就绪：https:\/\/demo-fake-tunnel-123\.trycloudflare\.com/);

    // 普通访客（无主机凭据）看到的状态一致，但不是主机
    const peerInfo = await getInfo(srv, {});
    assert.equal(peerInfo.isHost, false);
    assert.equal(peerInfo.tunnel.status, 'ready');

    // 主机关闭隧道 → 状态归零，子进程被结束，且不会误报成 error
    const del = await fetch(srv.url + '/api/tunnel', { method: 'DELETE', headers: { cookie: srv.cookie } });
    assert.equal(del.status, 200);
    assert.equal((await del.json()).tunnel.status, 'off');
    await waitFor(async () => (await getInfo(srv)).tunnel.status === 'off');
    await waitFor(() => !alive(pid1), 6000);
    await sleep(350);
    assert.equal((await getInfo(srv)).tunnel.status, 'off');

    // 再次开启（POST）
    fs.rmSync(pidFile, { force: true });
    const post = await fetch(srv.url + '/api/tunnel', { method: 'POST', headers: { cookie: srv.cookie } });
    assert.equal(post.status, 200);
    const started = await post.json();
    assert.ok(['starting', 'ready'].includes(started.tunnel.status));
    const ready2 = await waitFor(async () => { const d = await getInfo(srv); return d.tunnel.status === 'ready' ? d : null; });
    assert.equal(ready2.tunnel.url, 'https://demo-fake-tunnel-123.trycloudflare.com');
    const pid2 = await waitFor(() => readPid(pidFile));
    assert.ok(alive(pid2));

    // 经过代理 / 隧道转发的请求、或无主机凭据的请求都不能管理隧道
    const proxied = await fetch(srv.url + '/api/tunnel', { method: 'POST', headers: { cookie: srv.cookie, 'cf-connecting-ip': '203.0.113.9' } });
    assert.equal(proxied.status, 403); await proxied.text();
    const unauth = await fetch(srv.url + '/api/tunnel', { method: 'DELETE' });
    assert.equal(unauth.status, 403); await unauth.text();
    const unknownProvider = await fetch(srv.url + '/api/tunnel?provider=whatever', { method: 'POST', headers: { cookie: srv.cookie } });
    // 自定义模式下 provider 参数被忽略，返回当前就绪状态
    assert.equal(unknownProvider.status, 200);
    assert.equal((await unknownProvider.json()).tunnel.status, 'ready');
    assert.equal((await getInfo(srv)).tunnel.status, 'ready');

    // 停止服务：隧道进程一并结束，暂存目录被清空
    assert.equal(await stopServer(srv), 0);
    await waitFor(() => !alive(pid2), 6000);
    assert.equal(fs.existsSync(srv.storageDir), false);
  } finally {
    try { fs.rmSync(pidFile, { force: true }); } catch { /* 忽略 */ }
    if (srv.child.exitCode === null) srv.child.kill();
  }
});

test('不启用隧道时：tunnel 为 off，提供商列表为 cloudflared/ssh，未知 provider 参数被拒绝', async () => {
  const srv = await startServer();
  try {
    const d = await getInfo(srv);
    assert.equal(d.tunnel.status, 'off');
    assert.deepEqual(d.tunnelProviders, ['cloudflared', 'ssh']);
    const bad = await fetch(srv.url + '/api/tunnel?provider=nope', { method: 'POST', headers: { cookie: srv.cookie } });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /未知的隧道方式/);
    const del = await fetch(srv.url + '/api/tunnel', { method: 'DELETE', headers: { cookie: srv.cookie } });
    assert.equal(del.status, 200);
    assert.equal((await del.json()).tunnel.status, 'off');
    assert.equal(await stopServer(srv), 0);
  } finally {
    if (srv.child.exitCode === null) srv.child.kill();
  }
});

test('隧道失败路径：进程退出、缺少 cloudflared、超时，以及重试', async () => {
  // 1) 隧道进程立即退出
  const srv1 = await startServer(
    ['--port', '0', '--tunnel-cmd', 'node fixtures/fake-tunnel.mjs {port}'],
    { FAKE_TUNNEL_MODE: 'exit', LOCALPORTER_TUNNEL_PROBE: '0' }
  );
  try {
    const failed = await waitFor(async () => { const d = await getInfo(srv1); return d.tunnel.status === 'error' ? d : null; });
    assert.match(failed.tunnel.error, /隧道进程已退出/);
    assert.match(failed.tunnel.error, /退出码 3/);
    const retry = await fetch(srv1.url + '/api/tunnel', { method: 'POST', headers: { cookie: srv1.cookie } });
    assert.equal(retry.status, 200);
    assert.ok(['starting', 'error'].includes((await retry.json()).tunnel.status));
    const failedAgain = await waitFor(async () => { const d = await getInfo(srv1); return d.tunnel.status === 'error' ? d : null; });
    assert.match(failedAgain.tunnel.error, /退出码 3/);
    // 隧道失败不影响局域网服务
    assert.equal((await fetch(srv1.url + '/api/info')).status, 200);
    assert.equal(await stopServer(srv1), 0);
  } finally {
    if (srv1.child.exitCode === null) srv1.child.kill();
  }

  // 2) 指定的 cloudflared 不存在
  const srv2 = await startServer(['--port', '0', '--tunnel', '--cloudflared', 'C:\\definitely-missing\\cloudflared.exe']);
  try {
    const failed = await waitFor(async () => { const d = await getInfo(srv2); return d.tunnel.status === 'error' ? d : null; });
    assert.match(failed.tunnel.error, /找不到指定的 cloudflared/);
    assert.equal(failed.tunnel.provider, 'cloudflared');
    assert.equal(await stopServer(srv2), 0);
  } finally {
    if (srv2.child.exitCode === null) srv2.child.kill();
  }

  // 3) 超时：一直没有输出公网地址 → 转为 error 并结束子进程
  const pidFile = path.join(os.tmpdir(), 'lp-fake-silent-' + process.pid + '-' + Date.now() + '.pid');
  const srv3 = await startServer(
    ['--port', '0', '--tunnel-cmd', 'node fixtures/fake-tunnel.mjs {port}'],
    { FAKE_TUNNEL_MODE: 'silent', FAKE_TUNNEL_PIDFILE: pidFile, LOCALPORTER_TUNNEL_PROBE: '0', LOCALPORTER_TUNNEL_TIMEOUT_MS: '2200' }
  );
  try {
    const failed = await waitFor(async () => { const d = await getInfo(srv3); return d.tunnel.status === 'error' ? d : null; }, 9000);
    assert.match(failed.tunnel.error, /超时/);
    assert.match(failed.tunnel.error, /2 秒/);
    const pid = await waitFor(() => readPid(pidFile));
    await waitFor(() => !alive(pid), 6000);
    assert.equal(await stopServer(srv3), 0);
  } finally {
    try { fs.rmSync(pidFile, { force: true }); } catch { /* 忽略 */ }
    if (srv3.child.exitCode === null) srv3.child.kill();
  }
});

test('隧道地址变化时更新并广播 tunnel 事件（SSH 免费线路会轮换域名）', async () => {
  const srv = await startServer(
    ['--port', '0', '--tunnel-cmd', 'node fixtures/fake-tunnel.mjs {port}'],
    { FAKE_TUNNEL_MODE: 'rotate', LOCALPORTER_TUNNEL_PROBE: '0' }
  );
  const ctrl = new AbortController();
  try {
    const res = await fetch(srv.url + '/api/events?clientId=rotate-watcher-1&name=watch', { signal: ctrl.signal, headers: { Accept: 'text/event-stream' } });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const urls = [];
    const record = (t) => {
      if (t && t.status === 'ready' && t.url && urls[urls.length - 1] !== t.url) urls.push(t.url);
    };
    let buf = '';
    // 后台持续读取，不能用 Promise.race 丢弃未完成的 reader.read()
    const pump = (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            const dataLine = block.split('\n').find((l) => l.startsWith('data: '));
            if (!dataLine) continue;
            const payload = JSON.parse(dataLine.slice(6));
            if (block.includes('event: welcome')) record(payload.tunnel);
            else if (block.includes('event: tunnel')) record(payload);
          }
        }
      } catch { /* 主动中止 */ }
    })();
    await waitFor(() => urls.length >= 2, 9000);
    ctrl.abort();
    await pump;
    assert.deepEqual(urls, ['https://first-demo-tunnel.trycloudflare.com', 'https://second-demo-tunnel.trycloudflare.com']);
    const finalInfo = await waitFor(async () => { const d = await getInfo(srv); return d.tunnel.url === 'https://second-demo-tunnel.trycloudflare.com' ? d : null; });
    assert.equal(finalInfo.tunnel.status, 'ready');
    assert.equal(await stopServer(srv), 0);
  } finally {
    ctrl.abort();
    if (srv.child.exitCode === null) srv.child.kill();
  }
});
