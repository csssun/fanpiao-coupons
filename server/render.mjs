import { cloudConfig, createRenderSite } from './cloud.mjs';
import { setup } from './setup.mjs';

async function main() {
  const port = Number(process.env.PORT || 10000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('PORT is invalid.');
  const cloud = cloudConfig();
  await setup();
  const { server, close } = createRenderSite(cloud);
  server.on('error', () => {
    console.error('Could not bind Render port.');
    process.exitCode = 1;
  });
  server.listen(port, '0.0.0.0', () => console.log('Coupon service ready. Health check at /healthz'));
  function stop() {
    close();
  }
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
try {
  await main();
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
