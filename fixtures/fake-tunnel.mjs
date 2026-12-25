// 测试用伪隧道程序：模拟 cloudflared / 自定义隧道命令的输出，并保持运行直到被杀掉。
// 行为由环境变量 FAKE_TUNNEL_MODE 决定：ready（默认）| silent | exit | rotate
import fs from 'node:fs';

const mode = process.env.FAKE_TUNNEL_MODE || 'ready';
const port = process.argv[2] || '';
if (process.env.FAKE_TUNNEL_PIDFILE) {
  try { fs.writeFileSync(process.env.FAKE_TUNNEL_PIDFILE, String(process.pid)); } catch { /* 忽略 */ }
}

if (mode === 'silent') {
  // 不输出任何地址，用于测试超时
  setInterval(() => {}, 1000);
} else if (mode === 'exit') {
  console.error('fake tunnel: fatal error, exiting');
  process.exit(3);
} else if (mode === 'rotate') {
  // 模拟 localhost.run 免费线路的域名轮换
  console.log('tunnel url: https://first-demo-tunnel.trycloudflare.com');
  setTimeout(() => {
    console.log('rotated to: https://second-demo-tunnel.trycloudflare.com');
  }, 1500);
  setInterval(() => {}, 1000);
} else {
  console.log('INF noise link https://api.trycloudflare.com/tunnel');
  console.log('+--------------------------------------------------------------------------------------------+');
  console.log('|  Your quick Tunnel has been created! Visit it at (it may take some time to be reachable):  |');
  console.log('|  https://demo-fake-tunnel-123.trycloudflare.com                                            |');
  console.log('+--------------------------------------------------------------------------------------------+');
  console.log('fake tunnel forwarding for port ' + port);
  setInterval(() => {}, 1000);
}
