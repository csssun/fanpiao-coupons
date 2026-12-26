import { setup } from './setup.mjs';
import { createSite } from './site.mjs';
import { spawn } from 'node:child_process';
const demo = process.argv.includes('--demo');
const port = demo ? 4877 : 4876;
const url = 'http://127.0.0.1:' + port + '/';
function open() {
  if (!process.argv.includes('--open')) return;
  const b =
    process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const c = spawn(b, [url], { windowsHide: true, stdio: 'ignore' });
  c.on('error', () => {});
  c.unref();
}
// A second Start reopens the existing service and does not create another profile.
let running = false;
try {
  const response = await fetch(url + 'health', { redirect: 'error', signal: AbortSignal.timeout(900) });
  const status = await response.json();
  if (status?.app === 'fanpiao-1' && status.mode === (demo ? 'demo' : 'local')) {
    console.log('服务正在运行  ' + url);
    open();
    running = true;
  }
} catch {}
if (!running) {
  if (!demo) {
    try {
      await setup();
    } catch (e) {
      console.error(e.message);
      process.exit(1);
    }
  }
  const { server, flow } = createSite({ demo });
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') console.error('端口已被使用。如已启动本程序，请打开 ' + url + ' 。');
    else console.error('本地服务启动失败，请检查端口。');
    process.exitCode = 1;
  });
  server.listen(port, '127.0.0.1', () => {
    console.log((demo ? '体验版，不会发券' : '本机个人版') + '  ' + url + '  ·  按 Ctrl+C 退出');
    open();
  });
  function stop() {
    flow.close();
    server.close();
    server.closeAllConnections();
  }
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
