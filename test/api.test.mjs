import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { localSystemName } from '../lib/device-name.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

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
          hostUrl: 'http://localhost:' + port + '/?host=' + token,
          storageDir: dirMatch[1].trim(), exitPromise,
          output: () => out,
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

function openSSE(baseUrl, clientId, name, opts = {}) {
  const controller = new AbortController();
  const events = [];
  let cursor = 0;
  let buffer = '';
  let wake = null;
  function signal() { if (wake) { const w = wake; wake = null; w(); } }

  const ready = (async () => {
    const headers = { Accept: 'text/event-stream' };
    if (opts.cookie) headers.Cookie = opts.cookie;
    const res = await fetch(baseUrl + '/api/events?clientId=' + encodeURIComponent(clientId) + '&name=' + encodeURIComponent(name) + (opts.auto ? '&auto=1' : ''), {
      signal: controller.signal,
      headers,
    });
    if (!res.ok || !res.body) throw new Error('SSE 连接失败：' + res.status);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let idx;
          while ((idx = buffer.indexOf('\n\n')) >= 0) {
            const block = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            let event = 'message';
            const dataLines = [];
            for (const line of block.split('\n')) {
              if (line.startsWith('event:')) event = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
            }
            if (!dataLines.length) continue;
            events.push({ event, data: JSON.parse(dataLines.join('\n')) });
            signal();
          }
        }
      } catch (err) { /* 主动关闭或连接中断 */ }
    })();
  })();
  ready.catch(() => {});

  async function next(eventName, predicate = () => true, timeoutMs = 5000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      for (let i = cursor; i < events.length; i++) {
        if (events[i].event === eventName && predicate(events[i].data)) {
          cursor = i + 1;
          return events[i].data;
        }
      }
      const left = deadline - Date.now();
      if (left <= 0) {
        throw new Error('等待 SSE 事件超时：' + eventName + '；已收到：[' + events.map((e) => e.event).join(', ') + ']');
      }
      await new Promise((resolve) => {
        const timer = setTimeout(() => { if (wake === onWake) wake = null; resolve(); }, left);
        const onWake = () => { clearTimeout(timer); resolve(); };
        wake = onWake;
      });
    }
  }

  async function expectNone(eventName, ms = 300) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (events.slice(cursor).some((e) => e.event === eventName)) {
        throw new Error('不应收到 SSE 事件：' + eventName);
      }
      await sleep(30);
    }
  }

  function close() { controller.abort(); signal(); }
  return { ready, next, expectNone, close, events };
}

async function upload(baseUrl, { clientId, name, target, body }) {
  const q = new URLSearchParams();
  q.set('name', name);
  if (target) q.set('target', target);
  const headers = {};
  if (clientId) headers['x-client-id'] = clientId;
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body ?? '');
  headers['content-length'] = String(buf.length);
  const res = await fetch(baseUrl + '/api/files?' + q.toString(), { method: 'POST', headers, body: buf });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (err) { /* 非 JSON */ }
  return { status: res.status, json, text };
}

function rawHttp(port, chunks) {
  return new Promise((resolve) => {
    const sock = net.connect(port, '127.0.0.1', () => {
      for (const c of chunks) sock.write(c);
      sock.end();
    });
    let data = '';
    sock.setEncoding('utf8');
    sock.on('data', (d) => { data += d; });
    sock.on('error', () => {});
    sock.on('close', () => resolve(data));
  });
}

// ===========================================================================
// 1. 完整流程
// ===========================================================================
test('完整流程：双向传输、定向隔离、送达回执、撤回、重连与停止清理', async () => {
  const srv = await startServer();
  const cleanups = [];
  try {
    // ---------- 静态资源与信息接口 ----------
    const home = await fetch(srv.url + '/');
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type'), /text\/html/);
    assert.match(await home.text(), /LocalPorter/);
    const appJs = await fetch(srv.url + '/app.js');
    assert.equal(appJs.status, 200);
    assert.match(appJs.headers.get('content-type'), /javascript/);
    await appJs.text();
    const css = await fetch(srv.url + '/styles.css');
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /text\/css/);
    await css.text();
    const fav = await fetch(srv.url + '/favicon.svg');
    assert.equal(fav.status, 200);
    await fav.text();
    const ico = await fetch(srv.url + '/favicon.ico');
    assert.equal(ico.status, 204);
    const nf = await fetch(srv.url + '/nope');
    assert.equal(nf.status, 404);
    await nf.json();
    const napi = await fetch(srv.url + '/api/nope');
    assert.equal(napi.status, 404);
    assert.equal((await napi.json()).error, '接口不存在');

    // 主机凭据：带 ?host= 访问 → 302 写入 HttpOnly Cookie；无凭据的本机访问按普通访客处理
    const claim = await fetch(srv.hostUrl, { redirect: 'manual' });
    assert.equal(claim.status, 302);
    assert.equal(claim.headers.get('location'), '/');
    const setCookie = claim.headers.get('set-cookie') || '';
    assert.ok(setCookie.startsWith('lp_host=' + srv.token + ';'), '应下发与启动凭据一致的 Cookie：' + setCookie);
    assert.match(setCookie, /; HttpOnly; SameSite=Strict; Path=\/; Max-Age=\d+$/);
    const badClaim = await fetch(srv.url + '/?host=wrong-token', { redirect: 'manual' });
    assert.equal(badClaim.status, 200);
    assert.equal(badClaim.headers.get('set-cookie'), null);
    assert.match(await badClaim.text(), /LocalPorter/);

    const infoPlain = await (await fetch(srv.url + '/api/info')).json();
    assert.equal(infoPlain.isHost, false, '没有主机凭据的本机访问应按普通访客处理');
    assert.equal(infoPlain.version, '1.3.0');
    assert.equal(infoPlain.tunnel.status, 'off');
    assert.deepEqual(infoPlain.tunnelProviders, ['cloudflared', 'ssh']);
    assert.equal(infoPlain.viaTunnel, true, '本机无主机凭据的访问应按隧道/访客处理');

    const info = await (await fetch(srv.url + '/api/info', { headers: { cookie: srv.cookie } })).json();
    assert.equal(info.app, 'LocalPorter');
    assert.equal(info.version, '1.3.0');
    assert.equal(info.port, srv.port);
    assert.equal(info.isHost, true);
    assert.equal(info.viaTunnel, false);
    assert.ok(Array.isArray(info.urls));
    assert.equal(typeof info.hostname, 'string');

    // 经过代理 / 隧道（带转发头）的请求即使带 Cookie 也不能当主机；没有 Cookie 的本机请求同样不行
    const proxiedInfo = await (await fetch(srv.url + '/api/info', { headers: { cookie: srv.cookie, 'cf-connecting-ip': '203.0.113.9' } })).json();
    assert.equal(proxiedInfo.isHost, false);
    assert.equal(proxiedInfo.viaTunnel, true);
    const proxiedShutdown = await fetch(srv.url + '/api/shutdown', { method: 'POST', headers: { cookie: srv.cookie, 'x-forwarded-for': '203.0.113.9' } });
    assert.equal(proxiedShutdown.status, 403); await proxiedShutdown.text();
    const noCookieShutdown = await fetch(srv.url + '/api/shutdown', { method: 'POST' });
    assert.equal(noCookieShutdown.status, 403); await noCookieShutdown.text();
    const noCookieTunnel = await fetch(srv.url + '/api/tunnel', { method: 'POST' });
    assert.equal(noCookieTunnel.status, 403); await noCookieTunnel.text();

    // 通过局域网地址访问时应可用、且不被当作“主机”
    if (info.urls.length) {
      const lanBase = info.urls[0];
      const lanInfoRes = await fetch(lanBase + '/api/info', { signal: AbortSignal.timeout(4000) });
      const lanInfo = await lanInfoRes.json();
      assert.equal(lanInfo.isHost, false, '通过局域网地址访问时应识别为非主机');
      assert.ok(lanInfo.urls.includes(lanBase));
      const lanShutdown = await fetch(lanBase + '/api/shutdown', { method: 'POST', signal: AbortSignal.timeout(4000) });
      assert.equal(lanShutdown.status, 403);
      await lanShutdown.text();
      // 非本机来源即使伪造了主机 Cookie 也不是主机
      const lanShutdownCookie = await fetch(lanBase + '/api/shutdown', { method: 'POST', headers: { cookie: srv.cookie }, signal: AbortSignal.timeout(4000) });
      assert.equal(lanShutdownCookie.status, 403);
      await lanShutdownCookie.text();
      const lanTunnel = await fetch(lanBase + '/api/tunnel', { method: 'POST', headers: { cookie: srv.cookie }, signal: AbortSignal.timeout(4000) });
      assert.equal(lanTunnel.status, 403);
      await lanTunnel.text();
    }

    // ---------- 设备上线 ----------
    const A = 'client-aaaa-1111', B = 'client-bbbb-2222', C = 'client-cccc-3333';
    const badSse = await fetch(srv.url + '/api/events?clientId=x&name=abc');
    assert.equal(badSse.status, 400);
    await badSse.json();

    const sseA = openSSE(srv.url, A, '张三'); cleanups.push(sseA); await sseA.ready;
    const wA = await sseA.next('welcome');
    assert.equal(wA.you.id, A);
    assert.equal(wA.you.name, '张三');
    assert.deepEqual(wA.files, []);
    assert.deepEqual(wA.clients.map((c) => c.id), [A]);
    assert.equal(wA.tunnel.status, 'off');

    const sseB = openSSE(srv.url, B, '李四'); cleanups.push(sseB); await sseB.ready;
    const wB = await sseB.next('welcome');
    assert.deepEqual(wB.clients.map((c) => c.id).sort(), [A, B].sort());
    await sseA.next('presence', (d) => d.clients.length === 2 && d.clients.some((c) => c.id === B && c.name === '李四'));

    const sseC = openSSE(srv.url, C, '王五'); cleanups.push(sseC); await sseC.ready;
    await sseC.next('welcome');
    await sseA.next('presence', (d) => d.clients.length === 3);
    await sseB.next('presence', (d) => d.clients.length === 3);

    // ---------- A → B 定向发送（中文、空格、全角括号、# 号文件名）----------
    const name1 = '项目 报告（终版） #1.txt';
    const payload1 = Buffer.concat([Buffer.from('你好，李四！\n'), crypto.randomBytes(256 * 1024)]);
    const up1 = await upload(srv.url, { clientId: A, name: name1, target: B, body: payload1 });
    assert.equal(up1.status, 201, up1.text);
    assert.equal(up1.json.name, name1);
    assert.equal(up1.json.size, payload1.length);
    assert.equal(up1.json.senderId, A);
    assert.equal(up1.json.senderName, '张三');
    assert.equal(up1.json.targetId, B);
    assert.equal(up1.json.targetName, '李四');
    assert.deepEqual(up1.json.savedBy, []);
    const fileId1 = up1.json.id;

    const addB = await sseB.next('file-added', (d) => d.id === fileId1);
    assert.equal(addB.name, name1);
    const addA = await sseA.next('file-added', (d) => d.id === fileId1);
    assert.equal(addA.targetName, '李四');
    await sseC.expectNone('file-added', 350); // 王五看不到发给李四的专属文件

    // ---------- 权限与隔离 ----------
    const dlC = await fetch(srv.url + '/api/files/' + fileId1 + '/download?client=' + C);
    assert.equal(dlC.status, 403); await dlC.text();
    const dlNoClient = await fetch(srv.url + '/api/files/' + fileId1 + '/download');
    assert.equal(dlNoClient.status, 403); await dlNoClient.text();
    const delC = await fetch(srv.url + '/api/files/' + fileId1, { method: 'DELETE', headers: { 'x-client-id': C } });
    assert.equal(delC.status, 403); await delC.json();
    const delNoClient = await fetch(srv.url + '/api/files/' + fileId1, { method: 'DELETE' });
    assert.equal(delNoClient.status, 403); await delNoClient.json();
    const dl404 = await fetch(srv.url + '/api/files/' + '0'.repeat(24) + '/download?client=' + B);
    assert.equal(dl404.status, 404); await dl404.json();

    // ---------- B 保存：内容、响应头、送达回执 ----------
    const dlB = await fetch(srv.url + '/api/files/' + fileId1 + '/download?client=' + B);
    assert.equal(dlB.status, 200);
    assert.equal(dlB.headers.get('content-length'), String(payload1.length));
    assert.equal(dlB.headers.get('content-type'), 'application/octet-stream');
    assert.equal(dlB.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(dlB.headers.get('cache-control'), 'no-store');
    const cd = dlB.headers.get('content-disposition');
    assert.match(cd, /^attachment; filename="[\x20-\x7e]+"; filename\*=UTF-8''/);
    const star = cd.match(/filename\*=UTF-8''([^;]+)/);
    assert.equal(decodeURIComponent(star[1]), name1);
    const got1 = Buffer.from(await dlB.arrayBuffer());
    assert.equal(got1.length, payload1.length);
    assert.equal(sha256(got1), sha256(payload1));

    const updA = await sseA.next('file-updated', (d) => d.id === fileId1 && d.savedBy.some((s) => s.clientId === B));
    assert.equal(updA.savedBy[0].name, '李四');
    await sseB.next('file-updated', (d) => d.id === fileId1 && d.savedBy.some((s) => s.clientId === B));
    await sseC.expectNone('file-updated', 250); // 王五仍不应收到与己无关的事件

    // 重复下载不重复广播
    const dlB2 = await fetch(srv.url + '/api/files/' + fileId1 + '/download?client=' + B);
    assert.equal(dlB2.status, 200); await dlB2.arrayBuffer();
    await sseA.expectNone('file-updated', 300);

    // HEAD 请求只返回响应头
    const head = await fetch(srv.url + '/api/files/' + fileId1 + '/download?client=' + B, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), String(payload1.length));

    // ---------- B → A 反向发送（所有人可见）----------
    const name2 = '反向-李四的笔记.md';
    const payload2 = Buffer.from('# 反向传输\n\n' + '李四发给张三、王五都能看到。\n'.repeat(60));
    const up2 = await upload(srv.url, { clientId: B, name: name2, body: payload2 });
    assert.equal(up2.status, 201, up2.text);
    assert.equal(up2.json.targetId, null);
    assert.equal(up2.json.targetName, null);
    assert.equal(up2.json.senderName, '李四');
    const fileId2 = up2.json.id;
    await sseA.next('file-added', (d) => d.id === fileId2);
    await sseC.next('file-added', (d) => d.id === fileId2);
    await sseB.next('file-added', (d) => d.id === fileId2);

    const dlA = await fetch(srv.url + '/api/files/' + fileId2 + '/download?client=' + A);
    assert.equal(dlA.status, 200);
    const got2 = Buffer.from(await dlA.arrayBuffer());
    assert.equal(got2.length, payload2.length);
    assert.equal(sha256(got2), sha256(payload2));
    await sseB.next('file-updated', (d) => d.id === fileId2 && d.savedBy.some((s) => s.clientId === A));

    const dlC2 = await fetch(srv.url + '/api/files/' + fileId2 + '/download?client=' + C);
    assert.equal(dlC2.status, 200); await dlC2.arrayBuffer();
    await sseB.next('file-updated', (d) => d.id === fileId2 && d.savedBy.some((s) => s.clientId === C));

    // 发送者“保存”自己的文件不应产生送达回执
    const dlSelf = await fetch(srv.url + '/api/files/' + fileId2 + '/download?client=' + B);
    assert.equal(dlSelf.status, 200); await dlSelf.arrayBuffer();
    await sseB.expectNone('file-updated', 250);

    // ---------- 文件名清理与路径穿越防护 ----------
    const nasty = await upload(srv.url, { clientId: A, name: '..\\..\\evil\\秘密 文件.txt', body: Buffer.from('x') });
    assert.equal(nasty.status, 201, nasty.text);
    assert.equal(nasty.json.name, '秘密 文件.txt');
    assert.ok(fs.existsSync(path.join(srv.storageDir, 'files', nasty.json.id)));
    assert.ok(!fs.existsSync(path.join(srv.storageDir, 'evil')));
    assert.ok(!fs.existsSync(path.join(ROOT, 'evil')));
    const dlN = await fetch(srv.url + '/api/files/' + nasty.json.id + '/download?client=' + B);
    assert.equal(dlN.status, 200);
    const cdN = dlN.headers.get('content-disposition');
    assert.equal(decodeURIComponent(cdN.match(/filename\*=UTF-8''([^;]+)/)[1]), '秘密 文件.txt');
    await dlN.arrayBuffer();

    const dots = await upload(srv.url, { clientId: A, name: '...', body: Buffer.from('d') });
    assert.equal(dots.status, 201);
    assert.equal(dots.json.name, '未命名文件');
    const dotsDl = await fetch(srv.url + '/api/files/' + dots.json.id + '/download?client=' + C);
    assert.match(dotsDl.headers.get('content-disposition'), /filename="file"/);
    await dotsDl.arrayBuffer();

    const longUp = await upload(srv.url, { clientId: A, name: 'a'.repeat(200) + '.png', body: Buffer.from('p') });
    assert.equal(longUp.status, 201);
    assert.ok(Array.from(longUp.json.name).length <= 160, '过长文件名应被截断');
    assert.ok(longUp.json.name.endsWith('.png'), '截断后应保留扩展名');

    // ---------- 撤回 ----------
    const del1 = await fetch(srv.url + '/api/files/' + fileId1, { method: 'DELETE', headers: { 'x-client-id': A } });
    assert.equal(del1.status, 200);
    assert.deepEqual(await del1.json(), { ok: true });
    await sseB.next('file-removed', (d) => d.id === fileId1);
    await sseA.next('file-removed', (d) => d.id === fileId1);
    await sseC.expectNone('file-removed', 300); // 王五看不到针对李四的文件，也不应收到撤回事件
    const dlAfter = await fetch(srv.url + '/api/files/' + fileId1 + '/download?client=' + B);
    assert.equal(dlAfter.status, 404); await dlAfter.json();
    const delAgain = await fetch(srv.url + '/api/files/' + fileId1, { method: 'DELETE', headers: { 'x-client-id': A } });
    assert.equal(delAgain.status, 404); await delAgain.text();
    assert.ok(!fs.existsSync(path.join(srv.storageDir, 'files', fileId1)), '撤回后磁盘文件应被删除');

    const delN = await fetch(srv.url + '/api/files/' + nasty.json.id, { method: 'DELETE', headers: { 'x-client-id': A } });
    assert.equal(delN.status, 200); await delN.json();
    await sseC.next('file-removed', (d) => d.id === nasty.json.id);
    await sseB.next('file-removed', (d) => d.id === nasty.json.id);

    // ---------- 断线、改名重连（同一设备标识）----------
    sseA.close();
    await sseB.next('presence', (d) => d.clients.length === 2 && !d.clients.some((c) => c.id === A));

    const sseA2 = openSSE(srv.url, A, '张三丰'); cleanups.push(sseA2); await sseA2.ready;
    const wA2 = await sseA2.next('welcome');
    assert.equal(wA2.you.name, '张三丰');
    assert.ok(wA2.files.some((f) => f.id === fileId2), '重连后应能看到与自己相关的历史文件');
    assert.ok(!wA2.files.some((f) => f.id === fileId1), '已撤回的文件不应再出现');
    await sseB.next('presence', (d) => d.clients.some((c) => c.id === A && c.name === '张三丰'));

    // 重复连接（模拟网络重连时旧连接尚未失效）：旧连接关闭不应把新连接误删
    const sseB2 = openSSE(srv.url, B, '李四'); cleanups.push(sseB2); await sseB2.ready;
    const wB2 = await sseB2.next('welcome');
    assert.ok(wB2.clients.some((c) => c.id === B));
    const replaced = await sseB.next('replaced');
    assert.deepEqual(replaced, {}, '旧连接应收到 replaced 事件，以便前端换新身份而不是互相重连');
    // A 重连时服务端会广播一次 presence（[A, B, C]），先消费掉
    await sseA2.next('presence', (d) => d.clients.length === 3);
    // B 以同一标识重连后服务端再广播一次 presence；旧连接关闭不应再触发移除广播
    await sseA2.next('presence', (d) => d.clients.length === 3 && d.clients.some((c) => c.id === B));
    await sseA2.expectNone('presence', 400);

    // ---------- 停止服务：退出码、暂存目录清理 ----------
    const code = await stopServer(srv);
    assert.equal(code, 0);
    assert.equal(fs.existsSync(srv.storageDir), false, '停止服务后暂存目录应被清空');
    await assert.rejects(fetch(srv.url + '/api/info'));
  } finally {
    for (const s of cleanups) { try { s.close(); } catch (err) {} }
    if (srv.child.exitCode === null) srv.child.kill();
  }
});

// ===========================================================================
// 2. 边界与异常
// ===========================================================================
test('边界与异常：大小限制、未连接上传、目标校验、缺长度、截断上传、空文件', async () => {
  const srv = await startServer(['--port', '0'], { LOCALPORTER_MAX_SIZE: '1024' });
  const cleanups = [];
  try {
    const A = 'limit-client-aaaa', B = 'limit-client-bbbb';
    const sseA = openSSE(srv.url, A, '甲'); cleanups.push(sseA); await sseA.ready; await sseA.next('welcome');
    const sseB = openSSE(srv.url, B, '乙'); cleanups.push(sseB); await sseB.ready; await sseB.next('welcome');
    await sseA.next('presence', (d) => d.clients.length === 2);

    const tooBig = await upload(srv.url, { clientId: A, name: 'big.bin', target: B, body: Buffer.alloc(2048, 1) });
    assert.equal(tooBig.status, 413);
    assert.match(tooBig.json.error, /大小限制/);
    await sseB.expectNone('file-added', 300);

    const noClient = await upload(srv.url, { name: 'x.txt', body: Buffer.from('x') });
    assert.equal(noClient.status, 401);
    const badClient = await upload(srv.url, { clientId: 'ghost-client-0000', name: 'x.txt', body: Buffer.from('x') });
    assert.equal(badClient.status, 401);
    const self = await upload(srv.url, { clientId: A, name: 'x.txt', target: A, body: Buffer.from('x') });
    assert.equal(self.status, 400);
    assert.match(self.json.error, /不能发送给自己/);
    const offline = await upload(srv.url, { clientId: A, name: 'x.txt', target: 'offline-client-9999', body: Buffer.from('x') });
    assert.equal(offline.status, 400);
    assert.match(offline.json.error, /对方已离线/);

    // 缺少 Content-Length（Transfer-Encoding: chunked）
    const stream = new ReadableStream({
      start(c) { c.enqueue(new TextEncoder().encode('hello')); c.close(); },
    });
    const chunked = await fetch(srv.url + '/api/files?name=chunked.txt', {
      method: 'POST', headers: { 'x-client-id': A }, body: stream, duplex: 'half',
    });
    assert.equal(chunked.status, 411);
    await chunked.text();

    // 刚好在限制内
    const okBody = crypto.randomBytes(900);
    const ok = await upload(srv.url, { clientId: A, name: '刚好 900 字节.bin', target: B, body: okBody });
    assert.equal(ok.status, 201, ok.text);
    await sseB.next('file-added', (d) => d.id === ok.json.id);
    await sseA.next('file-added', (d) => d.id === ok.json.id);

    // 空文件
    const empty = await upload(srv.url, { clientId: A, name: '空文件.txt', target: B, body: Buffer.alloc(0) });
    assert.equal(empty.status, 201, empty.text);
    assert.equal(empty.json.size, 0);
    await sseB.next('file-added', (d) => d.id === empty.json.id);
    const dlEmpty = await fetch(srv.url + '/api/files/' + empty.json.id + '/download?client=' + B);
    assert.equal(dlEmpty.status, 200);
    assert.equal(dlEmpty.headers.get('content-length'), '0');
    assert.equal((await dlEmpty.arrayBuffer()).byteLength, 0);

    // 截断上传：声明 100 字节，只发 5 字节就断开
    const raw = 'POST /api/files?name=cut.bin&target=' + B + ' HTTP/1.1\r\nHost: localhost\r\nx-client-id: ' + A +
      '\r\nContent-Length: 100\r\nConnection: close\r\n\r\nshort';
    await rawHttp(srv.port, [raw]);
    await sleep(450);
    const dirEntries = fs.readdirSync(path.join(srv.storageDir, 'files')).sort();
    assert.deepEqual(dirEntries, [empty.json.id, ok.json.id].sort(), '截断上传不应留下文件或 .part 临时文件');
    await sseB.expectNone('file-added', 250);

    // 下载未知扩展名/无扩展名文件
    const noext = await upload(srv.url, { clientId: A, name: 'README', target: B, body: Buffer.from('no ext') });
    assert.equal(noext.status, 201, noext.text);
    const dlNoExt = await fetch(srv.url + '/api/files/' + noext.json.id + '/download?client=' + B);
    assert.equal(dlNoExt.status, 200);
    assert.match(dlNoExt.headers.get('content-disposition'), /filename="README"/);
    assert.equal(Buffer.from(await dlNoExt.arrayBuffer()).toString(), 'no ext');

    const code = await stopServer(srv);
    assert.equal(code, 0);
    assert.equal(fs.existsSync(srv.storageDir), false, '停止服务后暂存目录应被清空');
  } finally {
    for (const s of cleanups) { try { s.close(); } catch (err) {} }
    if (srv.child.exitCode === null) srv.child.kill();
  }
});

// ===========================================================================
// 3. 端口顺延
// ===========================================================================
test('端口被占用时自动顺延到下一个可用端口', async () => {
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, '0.0.0.0', resolve));
  const freePort = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));

  const srv1 = await startServer(['--port', String(freePort)]);
  let srv2;
  try {
    assert.equal(srv1.port, freePort);
    srv2 = await startServer(['--port', String(freePort)]);
    assert.notEqual(srv2.port, freePort);
    assert.ok(srv2.port > freePort && srv2.port <= freePort + 30);
    assert.match(srv2.output(), new RegExp('http://localhost:' + srv2.port));
    const info2 = await (await fetch(srv2.url + '/api/info')).json();
    assert.equal(info2.port, srv2.port);
  } finally {
    if (srv1.child.exitCode === null) await stopServer(srv1);
    if (srv2 && srv2.child.exitCode === null) await stopServer(srv2);
  }
});

// ===========================================================================
// 4. 命令行
// ===========================================================================
test('命令行：--version、--help、未知参数、非法端口', async () => {
  const run = (args) => new Promise((resolve) => {
    const child = spawn(process.execPath, ['server.js', ...args], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.setEncoding('utf8'); child.stdout.on('data', (d) => { out += d; });
    child.stderr.setEncoding('utf8'); child.stderr.on('data', (d) => { err += d; });
    child.on('exit', (code) => resolve({ code, out, err }));
  });
  const v = await run(['--version']);
  assert.equal(v.code, 0);
  assert.equal(v.out.trim(), '1.3.0');
  const help = await run(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.out, /用法/);
  assert.match(help.out, /--no-open/);
  assert.match(help.out, /--tunnel/);
  assert.match(help.out, /--tunnel-cmd/);
  const badProvider = await run(['--tunnel-provider', 'foo']);
  assert.equal(badProvider.code, 1);
  assert.match(badProvider.err, /只支持/);
  const conflict = await run(['--tunnel-cmd', 'echo x', '--tunnel-provider', 'ssh']);
  assert.equal(conflict.code, 1);
  assert.match(conflict.err, /不能与/);
  const bad = await run(['--bogus']);
  assert.equal(bad.code, 1);
  assert.match(bad.err, /未知参数/);
  const badPort = await run(['--port', 'abc']);
  assert.equal(badPort.code, 1);
  assert.match(badPort.err, /端口号/);
});

// ===========================================================================
// 5. 自动设备名称
// ===========================================================================
test('自动设备名称：主机使用系统计算机名，自定义名称保留，隧道式访客不会被误判', async () => {
  const srv = await startServer();
  const cleanups = [];
  try {
    // 1) 主机页面（带 ?host= 凭据的 Cookie）且未手动改名 → 自动使用系统计算机名
    const host = openSSE(srv.url, 'devname-host-0001', 'Windows 电脑', { cookie: srv.cookie, auto: true });
    cleanups.push(host); await host.ready;
    const wHost = await host.next('welcome');
    assert.equal(wHost.you.name, localSystemName(), '主机自动名称应为系统计算机名');
    assert.notEqual(wHost.you.name, 'Windows 电脑');
    host.close();

    await sleep(150);
    // 2) 主机手动设置过名称（auto=0）→ 保留自定义名称
    const custom = openSSE(srv.url, 'devname-host-0002', '我的工作电脑', { cookie: srv.cookie });
    cleanups.push(custom); await custom.ready;
    const wCustom = await custom.next('welcome');
    assert.equal(wCustom.you.name, '我的工作电脑');
    custom.close();

    await sleep(150);
    // 3) 本机回环但没有主机凭据（类似经本机转发的隧道访客）且 auto=1 → 保持客户端名称，不能套用主机名
    const guest = openSSE(srv.url, 'devname-guest-0001', 'Windows 电脑', { auto: true });
    cleanups.push(guest); await guest.ready;
    const wGuest = await guest.next('welcome');
    assert.equal(wGuest.you.name, 'Windows 电脑');
    assert.notEqual(wGuest.you.name, localSystemName());
    guest.close();
  } finally {
    for (const s of cleanups) { try { s.close(); } catch (err) {} }
    await sleep(100);
    if (srv.child.exitCode === null) { try { await stopServer(srv); } catch (err) { srv.child.kill(); } }
  }
});
