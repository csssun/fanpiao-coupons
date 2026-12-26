import http from 'node:http';
import path from 'node:path';
import { randomBytes, createHmac, timingSafeEqual } from 'node:crypto';
import { readFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { LocalAssistant, ClaimError } from './assistant.mjs';
import { ClaimFlow, shouldPrepare } from './flow.mjs';
import { personal, web, makeHome } from './paths.mjs';
import { statics, reply, body } from './site.mjs';

// A fresh random browser cookie and a tab identifier select one in-memory operation.
// This key is unique to the running instance. No shared login or reusable account is configured.
const cookieName = '__Host-fp_session';
const api = new Map([
  ['/api/status', 'GET'],
  ['/api/auth-status', 'GET'],
  ['/api/prepare-claim', 'POST'],
  ['/api/issue', 'POST'],
  ['/api/reauth', 'POST'],
  ['/api/cancel', 'POST'],
]);
export function cloudConfig(env = process.env) {
  const base =
    env.FANPIAO_PUBLIC_ORIGIN ||
    env.RENDER_EXTERNAL_URL ||
    (env.RENDER_EXTERNAL_HOSTNAME ? 'https://' + env.RENDER_EXTERNAL_HOSTNAME : '');
  let parsed;
  try {
    parsed = new URL(base);
  } catch {
    throw Error('Missing Render URL. Set FANPIAO_PUBLIC_ORIGIN to your HTTPS origin.');
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.port ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    parsed.pathname !== '/' ||
    !parsed.hostname.includes('.')
  )
    throw Error('One HTTPS origin without a path is required.');
  return {
    origin: parsed.origin,
    host: parsed.host,
    tempRoot: path.resolve(env.FANPIAO_TEMP || path.join(personal, 'sessions')),
  };
}
function browserSessions() {
  const key = randomBytes(32);
  const sign = (value) => createHmac('sha256', key).update(value).digest('base64url');
  return {
    issue() {
      const id = randomBytes(24).toString('base64url');
      return (
        cookieName + '=' + id + '.' + sign(id) + '; Secure; HttpOnly; Path=/; SameSite=Lax; Max-Age=3600'
      );
    },
    read(cookie = '') {
      const token = cookie
        .split(/;\s*/)
        .find((x) => x.startsWith(cookieName + '='))
        ?.slice(cookieName.length + 1);
      if (!token || !/^[A-Za-z0-9_-]{32}\.[A-Za-z0-9_-]{43}$/.test(token)) return null;
      const [id, mac] = token.split('.');
      return timingSafeEqual(Buffer.from(mac), Buffer.from(sign(id))) ? id : null;
    },
  };
}
const endStages = new Set(['done', 'expired', 'failed']);
const maxConcurrent = 2; // Conserve memory on a small, single Render instance.
const stopBusy = () => new ClaimError('BUSY', 429);
export function createRenderSite(
  config,
  { factory = (home) => new LocalAssistant(home), now = Date.now } = {}
) {
  const sessions = browserSessions(),
    entries = new Map(),
    retired = new Map(),
    cooldown = new Map();
  let recent = [];
  const root = path.resolve(config.tempRoot);
  if (root === path.parse(root).root || root === web || root.startsWith(web + path.sep))
    throw Error('Unsafe temporary directory.');
  async function removeVisitor(dir) {
    if (path.dirname(dir) !== root || !/^visitor-[a-zA-Z0-9]+$/.test(path.basename(dir)))
      throw Error('Refusing unrelated path');
    await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 });
  }
  function detach(e) {
    if (e.dispose) return e.dispose;
    e.dispose = (async () => {
      const t = e.flow?.active;
      if (t?.pending) await t.pending.catch(() => {});
      if (e.home) {
        const dir = path.resolve(e.home);
        // A helper process can recreate a cache just after its parent exits. Recheck
        // only paths created by this instance. Never enumerate other visitors' homes.
        retired.set(dir, now() + 10000);
        await removeVisitor(dir);
        e.home = null;
      }
    })().catch(() => {
      e.dispose = null;
      console.error('Temporary session cleanup needs retry.');
    });
    return e.dispose;
  }
  async function sweep() {
    const time = now();
    for (const [id, e] of entries) {
      if (e.working) continue;
      e.flow.cleanup();
      const t = e.flow.active;
      if (!t || endStages.has(t.stage)) {
        await detach(e);
        if (!e.home && !e.working && entries.get(id) === e && (!t || t.purge <= time)) entries.delete(id);
      }
    }
    for (const [k, v] of cooldown) if (v <= time) cooldown.delete(k);
    for (const [dir, due] of retired) {
      if (due > time) continue;
      await removeVisitor(dir);
      retired.delete(dir);
    }
  }
  async function begin(id, sid, input) {
    if (input.consent !== true) throw new ClaimError('CONFIRM');
    const previous = entries.get(id);
    if (previous) {
      if (previous.sid !== sid) throw new ClaimError('OTHER', 409);
      if (previous.working) return previous.flow?.status(sid) || { stage: 'preparing' };
    }
    const last = previous?.flow.status(sid);
    if (!shouldPrepare(last, input)) return last;
    const time = now();
    recent = recent.filter((t) => time - t < 60000);
    if (
      (cooldown.get(id) || 0) > time ||
      recent.length >= 12 ||
      (!previous && entries.size >= 220) ||
      [...entries.values()].filter((e) => e !== previous && (e.working || e.home)).length >= maxConcurrent
    )
      throw stopBusy();
    recent.push(time);
    cooldown.set(id, time + 3000);
    const e = { sid, working: true, flow: null, home: null, dispose: null };
    entries.set(id, e);
    try {
      if (previous) {
        // The new entry already owns this browser's slot. No other request can issue or
        // replace the old attempt while its waiter exits and its private directory is removed.
        if (last.stage === 'waiting') await previous.flow.reset(sid, last.id);
        await detach(previous);
      }
      await mkdir(root, { mode: 0o700, recursive: true });
      e.home = await mkdtemp(path.join(root, 'visitor-'));
      retired.delete(e.home);
      await makeHome(e.home);
      const p = await factory(e.home);
      const visitor = {
        ttl: p.ttl,
        async prepare(signal) {
          const result = await p.prepare(signal);
          // A fresh multi-user session must always receive its OWN interactive login.
          if (result?.authorized !== false || !result.url || result.url === last?.url)
            throw new ClaimError('AUTH', 502);
          return result;
        },
        wait: (signal, started) => p.wait(signal, started),
        issue: (signal) => p.issue(signal),
      };
      e.flow = new ClaimFlow(visitor, now);
      const answer = await e.flow.prepare(sid, { consent: true });
      if (endStages.has(answer.stage)) await detach(e);
      return answer;
    } catch (error) {
      e.flow?.close();
      await detach(e);
      entries.delete(id);
      throw error;
    } finally {
      e.working = false;
    }
  }
  async function handle(req, res) {
    try {
      const route = req.url.split('?')[0];
      const h = req.headers;
      if (route === '/healthz' && ['GET', 'HEAD'].includes(req.method))
        return reply(res, 200, { ok: true });
      if (h.host !== config.host || h['x-forwarded-proto']?.split(',')[0].trim() !== 'https')
        return reply(res, 403, { error: '请使用正式 HTTPS 部署地址。' });
      const id = sessions.read(h.cookie);
      if (route === '/runtime.js' && req.method === 'GET')
        return reply(res, 200, 'window.FP_RUNTIME="cloud";', 'text/javascript');
      if (statics.has(route) && req.method === 'GET') {
        const [file, mime] = statics.get(route);
        const raw = await readFile(path.join(web, file));
        const isIndex = file === 'index.html';
        const page = isIndex
          ? raw
              .toString('utf8')
              .replace('· 流程演示</title>', '· 一键领券</title>')
              .replace('在本机扫码授权', '通过本次美团授权')
          : raw;
        return reply(res, 200, page, mime, isIndex && !id ? { 'Set-Cookie': sessions.issue() } : {});
      }
      if (!api.has(route)) return reply(res, 404, { error: '未找到页面。' });
      if (req.method !== api.get(route)) return reply(res, 405, { error: '请求方式有误。' });
      const sid = h['x-session-id'];
      if (
        !id ||
        !/^[-a-zA-Z0-9_]{24,64}$/.test(sid || '') ||
        (h['sec-fetch-site'] && h['sec-fetch-site'] !== 'same-origin') ||
        (h.origin && h.origin !== config.origin) ||
        (req.method === 'POST' && h.origin !== config.origin)
      )
        return reply(res, 403, { code: 'RELOAD', error: '会话已结束，请刷新页面。' });
      const input = await body(req);
      let answer;
      if (route === '/api/prepare-claim') answer = await begin(id, sid, input);
      else {
        const e = entries.get(id);
        if (!e) {
          if (route === '/api/issue') throw new ClaimError('STALE', 409);
          return reply(res, 200, { stage: 'idle' });
        }
        if (e.sid !== sid) throw new ClaimError('OTHER', 409);
        if (!e.flow) return reply(res, 200, { stage: 'preparing' });
        if (route === '/api/issue') {
          if (e.working) return reply(res, 200, e.flow.status(sid));
          e.working = true;
          try {
            answer = await e.flow.issue(sid, input.id);
          } finally {
            e.working = false;
          }
        } else if (route === '/api/cancel' || route === '/api/reauth') {
          if (e.working) throw new ClaimError('STALE', 409);
          e.working = true;
          try {
            answer = await e.flow.reset(sid, input.id, false);
            await detach(e);
            if (!e.home) entries.delete(id);
          } finally {
            e.working = false;
          }
        } else answer = e.flow.status(sid);
        if (endStages.has(answer.stage)) await detach(e);
      }
      if (['BUSY', 'RESULT'].includes(answer.code))
        cooldown.set(id, now() + (answer.code === 'BUSY' ? 60000 : 30000));
      return reply(res, 200, answer);
    } catch (error) {
      const err = error instanceof ClaimError ? error : new ClaimError('SERVICE', 502);
      return reply(res, err.status, { error: err.message, code: err.code });
    }
  }
  const server = http.createServer({ maxHeaderSize: 8192, requestTimeout: 12000 }, handle);
  const timer = setInterval(() => {
    sweep().catch(() => {});
  }, 1000);
  timer.unref();
  async function close() {
    clearInterval(timer);
    server.close();
    server.closeAllConnections();
    await Promise.all(
      [...entries.values()].map(async (e) => {
        e.flow?.close();
        await detach(e);
      })
    );
    entries.clear();
    await Promise.all([...retired.keys()].map(removeVisitor));
    retired.clear();
  }
  return { server, close, sweep };
}
