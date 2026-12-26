import { spawn, execFile } from 'node:child_process';
import { commandArgs, scripts, isolatedEnv } from './paths.mjs';
import { ready } from './setup.mjs';

// The only allowed capabilities are consent, checking the result, coupons, and local sign-out.
// A browser can never choose a command, provide an argument, or run the ordering tools.
const commands = new Set([
  'get-device-token',
  'get-token',
  'auth-get-code',
  'auth-poll-token',
  'issue',
  'logout',
]);
const errors = {
  INSTALL: '组件校验失败，请联系站点维护者检查组件安装。',
  AUTH: '美团暂时没有返回授权链接，请稍后重新获取。',
  LOGIN: '授权未完成或已过期，请重新扫码。',
  BUSY: '操作过于频繁，请稍后再试。',
  SERVICE: '暂时无法连接美团服务，请检查网络后重试。',
  RESULT: '没有收到完整的领券回执，请先在美团核对红包卡券。',
  RETRY: '登录已过期，请重新扫码。',
  CANCELLED: '本次领券已取消。',
  LOGOUT: '未能退出本机授权，请关闭页面后重试。',
  CONFIRM: '请先查看授权说明，再开始领券。',
  STALE: '当前操作已失效，请刷新页面。',
  OTHER: '另一个页面正在领券，请先在原页面完成或取消。',
};
export class ClaimError extends Error {
  constructor(code, status = 400) {
    super(errors[code] || errors.SERVICE);
    this.code = code;
    this.status = status;
  }
}
const text = (x, len = 96) =>
  typeof x === 'string' && !/https?:\/\/|bearer\s|(?:token|secret|cookie|authorization)\s*[:=]/i.test(x)
    ? x.trim().slice(0, len)
    : '';
const isAlready = (d) => d?.cached === true || d?.error === 'ALREADY_RECEIVED';

export function checkedLink(raw) {
  let value;
  try {
    value = new URL(raw);
  } catch {
    throw new ClaimError('AUTH', 502);
  }
  if (
    value.protocol !== 'https:' ||
    value.username ||
    value.password ||
    value.port ||
    value.hash ||
    value.href.length > 1800 ||
    !(
      (value.hostname === 'dpurl.cn' && /^\/[a-zA-Z0-9_-]{4,80}$/.test(value.pathname) && !value.search) ||
      (value.hostname === 'passport.meituan.com' &&
        ['/useraccount/agentauth', '/api/account/userauth/redirect'].includes(value.pathname))
    )
  ) {
    throw new ClaimError('AUTH', 502);
  }
  return value.href;
}

function coupon(c) {
  const name = text(c?.name) || text(c?.couponName) || '美团优惠券';
  let discount = text(c?.discount_info, 64);
  if (!discount && Number.isSafeInteger(c?.couponValue) && c.couponValue > 0) {
    discount =
      (Number.isSafeInteger(c.priceLimit) && c.priceLimit > 0 ? '满' + c.priceLimit / 100 + '元减' : '') +
      c.couponValue / 100 +
      '元';
  }
  return { name, discount, period: text(c?.valid_period), note: text(c?.note, 120) };
}
function oneChannel(d, label) {
  const code = Number(d.code),
    total = Number(d.coupon_count);
  if (code === 401 || code === 403 || d.code === 'NO_TOKEN' || d.error === 'NO_TOKEN')
    return { label, state: 'expired', count: 0 };
  if ([509, 50200, 429].includes(code)) return { label, state: 'busy', count: 0 };
  // 1014 with no cached list is an ambiguous no-new-coupon result, never a new receipt.
  const count = Number.isSafeInteger(total) && total > 0 ? total : 0;
  const state = isAlready(d)
    ? 'already'
    : code === 1014
      ? 'empty'
      : d.ok !== false && d.success === true
        ? count
          ? 'won'
          : 'empty'
        : 'failed';
  return { label, state, count: state === 'won' || state === 'already' ? count : 0 };
}
export function receipt(raw = {}) {
  if (!raw || typeof raw !== 'object') throw new ClaimError('RESULT', 502);
  const channels =
    raw.a || raw.b
      ? [
          ['主活动', raw.a],
          ['专属活动', raw.b],
        ].filter((pair) => pair[1])
      : [['美团生活助手', raw]];
  const lines = channels.map(([name, d]) => oneChannel(d, name));
  const any = (state) => lines.some((x) => x.state === state);
  if (!any('won') && !any('already')) {
    if (any('expired')) throw new ClaimError('RETRY', 401);
    if (any('busy')) throw new ClaimError('BUSY', 429);
    if (any('failed')) throw new ClaimError('RESULT', 502);
  }
  const list = (d) =>
    Array.isArray(d?.display_coupons) ? d.display_coupons : Array.isArray(d?.coupons) ? d.coupons : [];
  const source =
    Array.isArray(raw.display_coupons) || Array.isArray(raw.coupons)
      ? list(raw)
      : channels.flatMap(([, c], i) => (['won', 'already'].includes(lines[i].state) ? list(c) : []));
  const coupons =
    any('won') || any('already') ? source.filter((c) => c && typeof c === 'object').map(coupon) : [];
  const count = lines.filter((x) => x.state === 'won').reduce((n, x) => n + x.count, 0);
  return {
    state: count ? 'won' : any('already') ? 'already' : 'empty',
    count,
    summary: text(raw.count_str, 200),
    channels: lines,
    coupons,
  };
}

function endProcess(c) {
  if (!c.pid || c.exitCode !== null || c.signalCode !== null) return;
  if (process.platform === 'win32') {
    // Limit cancellation to the process tree we own, including its synchronous CLI child.
    execFile(
      'taskkill.exe',
      ['/PID', String(c.pid), '/T', '/F'],
      { windowsHide: true, timeout: 5000 },
      () => {
        if (c.exitCode === null) c.kill();
      }
    );
  } else {
    try {
      process.kill(-c.pid, 'SIGTERM');
    } catch {
      c.kill();
    }
  }
}

// Never log the assistant's raw streams. Only the minimum, explicitly selected fields leave here.
function runCommand(home, action, signal, timeout = 30000, onStarted) {
  if (!commands.has(action) || signal?.aborted) throw new ClaimError('CANCELLED');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, commandArgs(action), {
      env: isolatedEnv(home),
      cwd: home || scripts,
      windowsHide: true,
      shell: false,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let startTimer;
    // The CLI has no remote readiness event. Allow the spawned poller a short startup
    // window. If it exits early, its result wins and no stale link is published.
    if (onStarted)
      child.once('spawn', () => {
        startTimer = setTimeout(() => {
          if (!stopped && !signal?.aborted && child.exitCode === null) onStarted();
        }, 1500);
      });
    let body = '',
      stopped = false;
    function stop() {
      if (!stopped) {
        stopped = true;
        endProcess(child);
      }
    }
    const timer = setTimeout(stop, timeout);
    signal?.addEventListener('abort', stop, { once: true });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (body.length + chunk.length > 1500000) stop();
      else if (!stopped) body += chunk;
    });
    child.on('error', () => {
      clearTimeout(startTimer);
      clearTimeout(timer);
      reject(new ClaimError('SERVICE', 502));
    });
    child.once('close', () => {
      clearTimeout(startTimer);
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      if (signal?.aborted) return reject(new ClaimError('CANCELLED'));
      try {
        if (stopped) throw new Error();
        const data = JSON.parse(body.trim());
        if (action === 'issue') return resolve(receipt(data));
        if ([509, 50200, 429].includes(Number(data.code))) throw new ClaimError('BUSY', 429);
        if (action === 'get-device-token') {
          if (data.ok !== true || !data.device_token) throw new ClaimError('SERVICE', 502);
          return resolve({ ready: true });
        }
        if (action === 'get-token') {
          if (typeof data.ok !== 'boolean') throw new ClaimError('SERVICE', 502);
          return resolve({ authorized: data.ok === true && !!data.token });
        }
        if (action === 'auth-get-code') {
          if (data.ok === true && data.type === 'token') return resolve({ authorized: true });
          if (data.ok === true && data.type === 'auth_link') {
            const out = { authorized: false, url: checkedLink(data.url) };
            if (Number.isSafeInteger(data.expiresAt) && data.expiresAt > 1000000000000)
              out.expiresAt = data.expiresAt;
            return resolve(out);
          }
          throw new ClaimError('AUTH', 502);
        }
        if (data.ok !== true) throw new ClaimError(action === 'logout' ? 'LOGOUT' : 'LOGIN', 502);
        resolve({ authorized: true });
      } catch (e) {
        reject(
          e instanceof ClaimError
            ? e
            : new ClaimError(
                action === 'issue' ? 'RESULT' : action === 'auth-poll-token' ? 'LOGIN' : 'SERVICE',
                502
              )
        );
      } finally {
        body = '';
      }
    });
  });
}
export class LocalAssistant {
  constructor(home) {
    this.home = home;
  }
  mode = 'local';
  ttl = 300000;
  async prepare(signal) {
    if (!(await ready())) throw new ClaimError('INSTALL', 503);
    // The published client manages its own device binding and cached account.
    // These checks only return flags. No credentials enter our HTTP state.
    await runCommand(this.home, 'get-device-token', signal, 8500);
    const existing = await runCommand(this.home, 'get-token', signal, 8500);
    if (existing.authorized) return existing;
    const deadline = Date.now() + this.ttl;
    const link = await runCommand(this.home, 'auth-get-code', signal);
    if (!link.authorized) link.expiresAt = Math.min(link.expiresAt ?? deadline, deadline);
    return link;
  }
  async wait(signal, onStarted) {
    return runCommand(this.home, 'auth-poll-token', signal, this.ttl + 2000, onStarted);
  }
  async issue(signal) {
    return runCommand(this.home, 'issue', signal, 45000);
  }
  async logout() {
    if (!(await ready())) throw new ClaimError('INSTALL', 503);
    return runCommand(this.home, 'logout', null);
  }
}
