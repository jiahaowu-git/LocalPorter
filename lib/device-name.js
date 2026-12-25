/**
 * 设备名称辅助：主机系统名、反向 DNS / NetBIOS 查询与名称规范化。
 */
import dns from 'node:dns';
import os from 'node:os';
import { spawn } from 'node:child_process';

/** 把主机名规范化为可直接展示的设备名（去域名后缀、控制字符，限制 24 字；IP / localhost 返回空串） */
export function shortDeviceName(raw) {
  let s = String(raw ?? '').trim().replace(/\.+$/, '');
  if (!s) return '';
  if (s.toLowerCase() === 'localhost') return '';
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(s)) return '';
  if (s.includes(':') && /^[0-9a-f:]+$/i.test(s)) return '';
  s = s.split('.')[0];
  s = s.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  return Array.from(s).slice(0, 24).join('');
}

/** 本机（服务端主机）的系统计算机名 */
export function localSystemName() {
  return shortDeviceName(os.hostname()) || '主机';
}

/** 解析 Windows nbtstat -A <ip> 输出中的计算机名（<00> UNIQUE Registered 行） */
export function parseNbtstatName(text) {
  if (!text) return '';
  const m = String(text).match(/^\s*(\S+?)\s*<00>\s+UNIQUE\s+Registered\b/m);
  return m ? shortDeviceName(m[1]) : '';
}

/** 反向 DNS 查询（带超时；查不到返回空串） */
export async function reverseDnsName(ip, timeoutMs = 1200) {
  let timer = null;
  try {
    const pending = dns.promises.reverse(ip);
    const result = await Promise.race([
      pending,
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); }),
    ]);
    if (Array.isArray(result) && result[0]) return shortDeviceName(result[0]);
  } catch { /* 查不到 */ }
  finally { if (timer) clearTimeout(timer); }
  return '';
}

/**
 * Windows NetBIOS 名称查询（仅 Windows；查不到返回空串）。
 * 自己用 spawn + 硬超时结束进程：多网卡环境下 nbtstat 会逐网卡重试，可能耗时数秒。
 */
export function netbiosName(ip, timeoutMs = 1600) {
  if (process.platform !== 'win32') return Promise.resolve('');
  return new Promise((resolve) => {
    let settled = false;
    let child = null;
    let timer = null;
    const finish = (name) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (child && child.exitCode === null) {
        try { child.kill(); } catch { /* 已退出 */ }
      }
      resolve(name || '');
    };
    try {
      child = spawn('nbtstat', ['-A', ip], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch { return resolve(''); }
    let out = '';
    child.stdout.setEncoding('latin1');
    child.stdout.on('data', (d) => { out += d; });
    child.on('error', () => finish(''));
    child.on('close', () => finish(parseNbtstatName(out)));
    timer = setTimeout(() => finish(''), timeoutMs);
  });
}
