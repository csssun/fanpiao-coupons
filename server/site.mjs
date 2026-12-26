import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { web } from './paths.mjs';
import { ClaimError, LocalAssistant } from './assistant.mjs';
import { PhonePair } from './phone.mjs';
import { ClaimFlow } from './flow.mjs';

export const statics = new Map([
  ['/', ['index.html', 'text/html']],
  ['/index.html', ['index.html', 'text/html']],
  ['/assets/food.webp', ['assets/food.webp', 'image/webp']],
  ['/assets/favicon.svg', ['assets/favicon.svg', 'image/svg+xml']],
  ['/app.css', ['app.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/mobile.js', ['mobile.js', 'text/javascript']],
  ['/vendor/qrcode.js', ['vendor/qrcode.js', 'text/javascript']],
  ['/preview.js', ['preview.js', 'text/javascript']],
]);
const api = new Map([
  ['/api/status', 'GET'],
  ['/api/prepare-claim', 'POST'],
  ['/api/auth-status', 'GET'],
  ['/api/issue', 'POST'],
  ['/api/cancel', 'POST'],
  ['/api/cancel-waiting', 'POST'],
  ['/api/reauth', 'POST'],
  ['/api/phone/start', 'POST'],
  ['/api/phone/stop', 'POST'],
  ['/api/phone/info', 'GET'],
  ['/api/phone/join', 'POST'],
]);
const policy =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const headers = {
  'Cache-Control': 'no-store, private',
  Pragma: 'no-cache',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': policy,
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'geolocation=(),microphone=(),camera=(),payment=()',
};
export async function body(req) {
  if (req.method !== 'POST') return {};
  if (req.headers['content-type'] !== 'application/json') throw new ClaimError('STALE', 415);
  let value = '';
  for await (const chunk of req) {
    value += chunk;
    if (value.length > 1024) throw new ClaimError('STALE', 413);
  }
  try {
    const d = JSON.parse(value);
    if (d && typeof d === 'object' && !Array.isArray(d)) return d;
  } catch {}
  throw new ClaimError('STALE', 400);
}
export function reply(r, code, data, type = 'application/json', extra = {}) {
  const val = type === 'application/json' ? JSON.stringify(data) : data;
  r.writeHead(code, {
    ...headers,
    ...extra,
    'Content-Type': type + (type.startsWith('image/') ? '' : '; charset=utf-8'),
  });
  r.end(val);
}
export function createSite({ provider = new LocalAssistant(), demo = false, network } = {}) {
  const flow = new ClaimFlow(provider);
  const secret = randomBytes(24).toString('base64url');
  const cookie = (demo ? 'fp_preview=' : 'fp_key=') + secret;
  async function handle(req, res, paired = null) {
    try {
      const url = req.url.split('?')[0];
      const h = req.headers;
      const host = paired?.host || '127.0.0.1:' + server.address().port;
      const origin = 'http://' + host;
      if (
        h.host !== host ||
        (!paired && req.socket.remoteAddress !== '127.0.0.1') ||
        h['x-forwarded-for'] ||
        h.forwarded ||
        h['x-forwarded-host'] ||
        h['x-real-ip']
      )
        return reply(res, 403, { error: '服务仅限本机访问。' });
      if (url === '/health' && !paired && req.method === 'GET')
        return reply(res, 200, { app: 'fanpiao-1', mode: demo ? 'demo' : 'local' });
      if (url === '/runtime.js' && req.method === 'GET')
        return reply(
          res,
          200,
          'window.FP_RUNTIME=' + JSON.stringify(demo ? 'demo' : paired ? 'phone' : 'local') + ';',
          'text/javascript'
        );
      if (statics.has(url) && req.method === 'GET') {
        const [file, mime] = statics.get(url);
        const extra =
          !paired && file === 'index.html'
            ? { 'Set-Cookie': cookie + '; HttpOnly; Path=/; SameSite=Strict' }
            : {};
        const raw = await readFile(path.join(web, file));
        const page =
          file === 'index.html' && !demo
            ? raw.toString('utf8').replace('· 流程演示</title>', '· 一键领券</title>')
            : raw;
        return reply(res, 200, page, mime, extra);
      }
      if (!api.has(url) || demo) return reply(res, 404, { error: '页面不存在。' });
      if (req.method !== api.get(url)) return reply(res, 405, { error: '请求方式有误。' });
      const sid = h['x-session-id'],
        owner = paired ? paired.phone : sid;
      const joining = !!paired && url === '/api/phone/join';
      const expected = paired ? paired.cookie : cookie;
      if (
        !/^[-a-zA-Z0-9_]{24,64}$/.test(sid || '') ||
        (!joining &&
          (!expected || !h.cookie?.split(/;\s*/).includes(expected) || (paired && paired.sid !== sid))) ||
        (h['sec-fetch-site'] && h['sec-fetch-site'] !== 'same-origin') ||
        (h.origin && h.origin !== origin) ||
        (req.method === 'POST' && h.origin !== origin)
      )
        return reply(res, 403, { error: '请刷新本机页面后重试。', code: 'RELOAD' });
      const input = await body(req);
      if (joining) {
        if (!pair.join(paired, input.pair, req.socket.remoteAddress, sid))
          return reply(res, 403, { error: '配对码已使用或已过期，请在电脑端重新生成。', code: 'PAIR' });
        return reply(res, 200, { ok: true }, 'application/json', {
          'Set-Cookie': paired.cookie + '; HttpOnly; Path=/; SameSite=Strict; Max-Age=900',
        });
      }
      if (
        paired &&
        (url.startsWith('/api/phone/') || url === '/api/reauth' || url === '/api/cancel-waiting')
      )
        return reply(res, 403, { error: '请在电脑上管理本机授权。', code: 'PAIR' });
      if (paired && paired !== pair.entry)
        return reply(res, 403, { error: '手机访问已结束。', code: 'PAIR' });
      if (url === '/api/phone/start') {
        if (input.trusted !== true) throw new ClaimError('CONFIRM');
        if (flow.active && !['done', 'failed', 'expired'].includes(flow.active.stage))
          throw new ClaimError('OTHER', 409);
        try {
          return reply(res, 200, await pair.start(owner));
        } catch (e) {
          return reply(res, 409, {
            code: 'PAIR',
            error:
              e.message === 'NO_WIFI'
                ? '没有可用的家庭网络，请连接可信 Wi-Fi。'
                : e.message === 'BUSY'
                  ? '其他页面正在配对，请先结束该连接。'
                  : '无法启用手机配对，请使用本机扫码。',
          });
        }
      }
      if (url === '/api/phone/info') return reply(res, 200, pair.info(owner));
      if (url === '/api/phone/stop') {
        pair.stop();
        return reply(res, 200, { mode: 'off' });
      }
      let data;
      switch (url) {
        case '/api/prepare-claim':
          data = await flow.prepare(owner, input);
          break;
        case '/api/issue':
          data = await flow.issue(owner, input.id);
          break;
        case '/api/reauth':
          data = await flow.reset(owner, input.id, true);
          break;
        case '/api/cancel':
          data = await flow.reset(owner, input.id, false);
          break;
        case '/api/cancel-waiting': {
          // Desktop recovery when a tab was closed. It cannot reveal a QR, take over or cancel an issue.
          const pending = flow.active;
          if (
            input.confirmCancel !== true ||
            !pending ||
            pending.stage !== 'waiting' ||
            pending.owner === pair.entry?.phone
          )
            throw new ClaimError('STALE', 409);
          data = await flow.reset(pending.owner, pending.id, false);
          break;
        }
        default:
          data = flow.status(owner);
      }
      return reply(res, 200, data);
    } catch (e) {
      const err = e instanceof ClaimError ? e : new ClaimError('SERVICE', 500);
      const otherWaiting =
        err.code === 'OTHER' &&
        !paired &&
        flow.active?.stage === 'waiting' &&
        flow.active.owner !== pair.entry?.phone;
      reply(res, err.status, {
        error: err.message,
        code: err.code,
        ...(otherWaiting ? { canCancelWaiting: true } : {}),
      });
    }
  }
  const server = http.createServer({ maxHeaderSize: 8192, requestTimeout: 12000 }, (req, res) =>
    handle(req, res)
  );
  const pair = new PhonePair(handle, flow, network);
  const sweep = setInterval(() => {
    flow.cleanup();
    pair.cleanup();
  }, 1000);
  sweep.unref();
  server.on('close', () => {
    clearInterval(sweep);
    pair.stop();
    flow.close();
  });
  return { server, flow, pair };
}
