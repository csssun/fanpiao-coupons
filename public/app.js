(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  if (!['demo', 'local', 'phone', 'cloud'].includes(window.FP_RUNTIME)) {
    $('notice').textContent = '无法读取运行环境，请刷新本页。';
    $('notice').hidden = false;
    return;
  }
  const cloud = window.FP_RUNTIME === 'cloud';
  const demo = window.FP_RUNTIME === 'demo',
    phone = window.FP_RUNTIME === 'phone';
  const inside = !demo && window.FanpiaoMobile.insideMeituan(navigator);
  const mobile = !demo && (phone || inside || window.FanpiaoMobile.isMobile(navigator));
  if (!demo) document.title = '懒人外卖神器 · 一键领券';
  let previewPhone = false;
  if (demo) {
    try {
      previewPhone = sessionStorage.getItem('fp.previewPhone') === 'yes';
    } catch {}
    if (new URLSearchParams(location.search).get('flow') === 'phone') previewPhone = true;
  }
  function demoFlow(active) {
    previewPhone = active;
    try {
      sessionStorage.setItem('fp.previewPhone', active ? 'yes' : 'no');
    } catch {}
    $('phone').textContent = active ? '电脑流程' : '手机流程';
    $('authBenefit').textContent = active ? '一键授权' : '一次扫码';
    $('caption').textContent = active ? '个人领券工具 · 手机流程演示' : '个人领券工具 · 离线演示版';
  }
  let autoLaunch = false;
  const openApp = window.FanpiaoMobile.controller({
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (id) => clearTimeout(id),
    hidden: () => document.hidden,
    visit: (url) => location.assign(url),
    inside,
    hint: () => {
      const note = $('appHint');
      if (note && current.stage === 'waiting')
        note.textContent = inside
          ? '若授权页未打开，请重新获取授权。'
          : '未打开美团？可再点上方按钮，或使用本次授权链接。';
    },
  });
  const el = (tag, cls, label) => {
    const a = document.createElement(tag);
    if (cls) a.className = cls;
    if (label !== undefined) a.textContent = label;
    return a;
  };
  function icon(name) {
    const a = document.createElementNS('http://www.w3.org/2000/svg', 'svg'),
      u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    a.setAttribute('class', 'ic');
    a.setAttribute('aria-hidden', 'true');
    u.setAttribute('href', '#' + name);
    a.append(u);
    return a;
  }
  function action(label, fn, cls = 'small-action', symbol) {
    const a = el('button', cls);
    a.type = 'button';
    if (symbol) a.append(icon(symbol));
    a.append(el('span', '', label));
    a.onclick = fn;
    return a;
  }
  function link(txt, url) {
    const a = el('a', '', txt);
    a.href = url;
    a.rel = 'noopener noreferrer';
    a.target = '_blank';
    return a;
  }
  const agreements = [
    ['《服务规则》', 'https://page.meituan.net/html/1781510159285_2567a9/index.html'],
    ['《用户协议》', 'https://rules-center.meituan.com/rule-detail/4/1'],
    ['《隐私政策》', 'https://rules-center.meituan.com/m/detail/guize/2'],
  ];
  function tabKey() {
    let key;
    try {
      key = sessionStorage.getItem('fp.tab');
    } catch {}
    if (!/^[-a-zA-Z0-9_]{24,64}$/.test(key || '')) {
      const b = new Uint8Array(20);
      crypto.getRandomValues(b);
      key = Array.from(b, (v) => v.toString(16).padStart(2, '0')).join('');
      try {
        sessionStorage.setItem('fp.tab', key);
      } catch {}
    }
    return key;
  }
  const sid = demo ? '' : tabKey();
  const api = demo
    ? window.createPreview()
    : async (op, data, controller = new AbortController()) => {
        const sentAt = Date.now();
        const timeout = setTimeout(
          () => controller.abort(),
          op === 'issue' || op === 'prepare-claim' ? 55000 : data ? 38000 : 10500
        );
        try {
          const r = await fetch('/api/' + op, {
            method: data ? 'POST' : 'GET',
            headers: { 'X-Session-Id': sid, ...(data ? { 'Content-Type': 'application/json' } : {}) },
            body: data ? JSON.stringify(data) : undefined,
            credentials: 'same-origin',
            cache: 'no-store',
            signal: controller.signal,
          });
          const answer = await r.json();
          if (!r.ok)
            throw Object.assign(new Error(answer.error || '请求未完成。'), {
              code: answer.code || 'REQUEST',
              canCancelWaiting: answer.canCancelWaiting === true,
            });
          // Do not extend an existing deadline when a suspended tab receives an old reply.
          if (answer.stage === 'waiting' && Number.isFinite(answer.serverNow)) {
            const receivedAt = Date.now();
            const transit = data ? 0 : Math.max(0, receivedAt - sentAt);
            answer.deadline = receivedAt + answer.expiresAt - answer.serverNow - transit;
          }
          return answer;
        } finally {
          clearTimeout(timeout);
        }
      };
  let current = { stage: 'boot' },
    refreshTimer,
    tick,
    reading = null,
    writing = false,
    resumeTimer,
    classic = false,
    retry = 0,
    revision = 0;
  const content = $('content');
  function changeStyle(compact) {
    classic = compact;
    document.body.classList.toggle('classic', compact);
    $('appearance').textContent = compact ? '插画样式' : '经典样式';
    try {
      sessionStorage.setItem('fp.style', compact ? 'classic' : 'illustrated');
    } catch {}
    $('welcome').querySelector('.sample-caption').textContent = compact
      ? '满40减20、满30减14 为往期示例，以实际发放为准'
      : '以上为往期券面示例，实际优惠以美团发放为准';
  }
  let initial = '';
  try {
    initial = sessionStorage.getItem('fp.style') || '';
  } catch {}
  changeStyle((new URLSearchParams(location.search).get('style') || initial) === 'classic');
  $('appearance').onclick = () => changeStyle(!classic);
  function toggle(open) {
    $('bodyPanel').hidden = !open;
    $('toggle').setAttribute('aria-expanded', String(open));
  }
  $('toggle').onclick = () => toggle($('bodyPanel').hidden);
  function badge(t, cls = '') {
    $('badge').textContent = t;
    $('badge').className = 'badge ' + cls;
  }
  function say(t) {
    $('speak').textContent = t;
  }
  function notice(text = '') {
    $('notice').hidden = !text;
    $('notice').textContent = text;
  }
  function subtitle(title, desc) {
    content.append(el('h2', '', title), el('p', 'desc', desc));
    say(title + '。' + desc);
  }
  function showIcon(name, cls = '') {
    const c = el('div', 'center-icon ' + cls);
    c.append(icon(name));
    content.append(c);
  }
  function showCard() {
    requestAnimationFrame(() => {
      const card = $('card'),
        rect = card.getBoundingClientRect();
      if (rect.top < 0 || rect.bottom > window.innerHeight - 15)
        card.scrollIntoView({
          block: rect.height > window.innerHeight - 40 ? 'start' : 'center',
          behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
        });
    });
  }
  function base(title, state, cls = '') {
    openApp.stop();
    content.classList.remove('check-pending');
    clearInterval(tick);
    clearTimeout(refreshTimer);
    notice();
    toggle(true);
    $('heading').textContent = title;
    badge(state, cls);
    $('welcome').hidden = true;
    content.hidden = false;
    content.replaceChildren();
    content.removeAttribute('aria-busy');
  }
  function home() {
    base(
      demo ? '领取双渠道券' : '一键领取外卖券',
      demo ? '演示版' : phone ? '手机已配对' : cloud ? '本人授权' : '本机个人版'
    );
    content.hidden = true;
    $('welcome').hidden = false;
    $('claimBtn').disabled = false;
    $('authBenefit').textContent = mobile || previewPhone ? '一键授权' : '一次扫码';
    $('trustText').textContent = demo
      ? '流程演示 · 不连接真实账号，不发放优惠券'
      : cloud
        ? '每人单独授权 · 仅限本人使用'
        : '仅限本人使用 · 授权由美团组件处理';
    $('welcome')
      .querySelector('.reason span')
      .replaceChildren(
        el('b', '', '怎么领券？'),
        document.createTextNode(
          demo
            ? previewPhone
              ? '点击领取会演示手机唤起美团、本人确认和自动续领。'
              : '点击下方按钮，在本页模拟扫码确认，查看两路领券结果。'
            : mobile
              ? cloud
                ? '点击后自动尝试唤起美团，确认后返回本页续领。服务器临时处理本次授权。'
                : '点击领取会尝试唤起美团 App，确认授权后返回本页自动领券。'
              : cloud
                ? '用本人美团 App 扫码确认后自动领券。本次授权由服务器临时处理。'
                : '点击下方按钮，用美团 App 扫码确认后自动领券。已授权时可直接领取。'
        )
      );
  }
  function loading(title, desc) {
    base('一键领取外卖券', '处理中', 'wait');
    content.setAttribute('aria-busy', 'true');
    const load = el('div', 'loading');
    load.append(el('div', 'spinner'), el('h2', '', title), el('p', 'desc', desc));
    content.append(load);
    say(title);
  }
  function qrCanvas(value) {
    const qr = window.qrcode(0, 'M');
    qr.addData(value);
    qr.make();
    const n = qr.getModuleCount();
    const factor = 9;
    const cv = el('canvas');
    cv.width = cv.height = (n + 8) * factor;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.fillStyle = '#20120d';
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++)
        if (qr.isDark(y, x)) ctx.fillRect((x + 4) * factor, (y + 4) * factor, factor, factor);
    cv.setAttribute('role', 'img');
    cv.setAttribute(
      'aria-label',
      demo ? '示例二维码，请点击模拟确认按钮' : '美团账号授权二维码，请用本人美团 App 扫描'
    );
    return cv;
  }
  function live(d) {
    return (
      current.stage === 'waiting' &&
      current.id === d.id &&
      current.url === d.url &&
      Date.now() < current.deadline
    );
  }
  function countdown() {
    if (current.stage !== 'waiting') return;
    const rest = Math.max(0, Math.ceil((current.deadline - Date.now()) / 1000));
    if ($('remaining'))
      $('remaining').textContent = Math.floor(rest / 60) + ':' + String(rest % 60).padStart(2, '0');
    if (!rest) {
      // Remove all actions and the canvas together, including on restoration from bfcache.
      loading('正在核对授权状态', '原链接已停止显示，请稍候。');
      later(100);
    }
  }
  function mobileConsent(d) {
    base('美团授权', '等待确认', 'wait');
    const url = window.FanpiaoMobile.authTarget(d.url);
    showIcon('shield');
    subtitle('请在美团 App 确认授权', '完成后回到这个页面，系统会自动继续领券。');
    const launch = (web = false) => {
      if (!live(d)) return refresh();
      openApp.launch(url, web);
    };
    const invoke = action(
      inside ? '继续美团授权' : '打开美团 App 登录',
      () => launch(),
      'primary',
      'arrow'
    );
    const tip = el('p', 'desc app-tip', autoLaunch ? '正在打开本次美团授权…' : '请点击按钮继续本次授权。');
    tip.id = 'appHint';
    content.append(invoke, tip);
    if (!inside) content.append(action('使用本次授权链接', () => launch(true), 'link'));
    const detail = el('details', 'alt-qr');
    detail.ontoggle = () => {
      if (detail.open) {
        openApp.stop();
        if (!live(d)) return refresh();
        if (!q.firstChild) {
          try {
            q.append(qrCanvas(url));
          } catch {
            notice('二维码生成失败，请重新获取授权。');
          }
        }
      }
    };
    const q = el('div', 'qr');
    detail.append(el('summary', '', '显示二维码'), q);
    content.append(detail);
    const launchNow = autoLaunch;
    autoLaunch = false;
    if (launchNow && !document.hidden && !$('modal').open && live(d)) launch();
  }
  function waiting(d) {
    if (previewPhone) {
      base('手机授权演示', '演示版', 'wait');
      showIcon('shield');
      subtitle(
        '模拟唤起美团 App',
        '实际使用时，请在美团 App 内确认，再返回本页。这里不会打开应用或使用你的账号。'
      );
    } else if (mobile) mobileConsent(d);
    else {
      base(demo ? '模拟扫码授权' : '扫码授权', demo ? '演示版' : '等待确认', 'wait');
      subtitle(
        demo ? '体验扫码领券' : '请用美团 App 扫码',
        demo ? '下方为演示码，点击模拟确认即可继续。' : '请核对授权对象与权限，确认后本页将自动领券。'
      );
      const qr = el('div', 'qr');
      try {
        qr.append(qrCanvas(demo ? d.url : window.FanpiaoMobile.authTarget(d.url)));
      } catch {
        notice('二维码未能生成，请刷新本页。');
      }
      content.append(qr);
    }
    const clock = el('div', 'clock'),
      time = el('b');
    time.id = 'remaining';
    clock.append(icon('clock'), '请在 ', time, ' 内确认');
    content.append(clock);
    if (demo)
      content.append(
        action(
          previewPhone ? '模拟已授权并返回' : '模拟扫码确认',
          () => send('confirm'),
          'primary',
          previewPhone ? 'arrow' : 'scan'
        )
      );
    else if (!mobile) {
      content.append(el('p', 'desc', '仅限本人扫描，请勿截图转发。'));
      const direct = link('打开本次美团授权', window.FanpiaoMobile.authTarget(d.url));
      direct.className = 'link';
      direct.onclick = (event) => {
        if (!live(d)) {
          event.preventDefault();
          refresh();
        }
      };
      content.append(direct);
    }
    const phoneView = mobile || previewPhone;
    const renew = action(
      phoneView ? '重新获取授权' : '换一张二维码',
      () => {
        if (current.stage === 'waiting' && current.id === d.id && current.url === d.url)
          send('prepare-claim', false, d.id);
      },
      'small-action renew',
      'rotate'
    );
    renew.id = 'renewAuth';
    const recovery = el('div', 'auth-recovery');
    recovery.append(el('span', '', phoneView ? '卡住或提示过期？' : '提示链接过期？'), renew);
    content.append(recovery);
    const row = el('div', 'option-row');
    row.append(
      action('取消领取', () => send('cancel'), 'small-action muted'),
      el('span', 'sep'),
      action('刷新状态', refresh, 'small-action', 'rotate')
    );
    content.append(row);
    tick = setInterval(countdown, 1000);
    countdown();
  }
  function displayList(coupons) {
    const box = el('div', 'vouchers'),
      pager = el('div', 'pager');
    let index = 0;
    const size = 8,
      last = Math.max(0, Math.ceil(coupons.length / size) - 1);
    function paint() {
      box.replaceChildren();
      for (const c of coupons.slice(index * size, (index + 1) * size)) {
        const card = el('div', 'voucher'),
          desc = el('article');
        desc.append(el('h3', '', c.name));
        if (c.note) desc.append(el('p', '', c.note));
        if (c.period) desc.append(el('p', '', c.period));
        card.append(el('div', 'sum', c.discount || '优惠券'), desc);
        box.append(card);
      }
      if (last > 0) {
        const prev = action(
          '上一页',
          () => {
            index--;
            paint();
            showCard();
          },
          ''
        );
        prev.disabled = index === 0;
        const next = action(
          '下一页',
          () => {
            index++;
            paint();
            showCard();
          },
          ''
        );
        next.disabled = index === last;
        pager.replaceChildren(prev, el('span', '', '第 ' + (index + 1) + ' / ' + (last + 1) + ' 页'), next);
      }
    }
    paint();
    content.append(box);
    if (last) content.append(pager);
  }
  function result(r) {
    const won = r.state === 'won',
      empty = r.state === 'empty';
    const label = won ? '领取成功' : empty ? '暂无新券' : '今日已领';
    base('领取结果', demo ? '演示版' : label, empty ? '' : 'good');
    showIcon(empty ? 'ticket' : 'check', empty ? '' : 'done');
    subtitle(
      won
        ? (demo ? '模拟领取 ' : '本次领取 ') + r.count + ' 张优惠券'
        : empty
          ? '目前没有可领取的新券'
          : '今天已领取过',
      demo
        ? '这是流程演示，没有向真实账户发券。'
        : empty
          ? '可稍后再试，或在美团 App 查看已有优惠券。'
          : won
            ? '请在美团 App「我的 → 红包卡券」核对到账。'
            : '今天已领取过，可在美团 App 查看已有优惠券。'
    );
    if (r.summary) content.append(el('p', 'result-note', r.summary));
    const lines = el('div', 'lines');
    for (const c of r.channels) {
      const row = el('div', 'status-row' + (['won', 'already'].includes(c.state) ? '' : ' attention'));
      const msg =
        {
          won: '领取 ' + c.count + ' 张',
          already: '今天已领',
          empty: '暂无新券',
          expired: '授权失效',
          busy: '请稍后再试',
          failed: '结果未确认',
        }[c.state] || '结果未确认';
      row.append(el('span', '', c.label), el('span', '', msg));
      lines.append(row);
    }
    content.append(lines);
    if (r.coupons.length) displayList(r.coupons);
    if (r.count > r.coupons.length)
      content.append(el('p', 'result-note', '此处只展示组件返回的部分明细，全部券请在美团 App 查看。'));
    if (demo) content.append(action('再体验一次', () => send('cancel'), 'primary', 'rotate'));
    else {
      const row = el('div', 'option-row');
      row.append(action('返回首页', () => send('cancel'), 'small-action muted'));
      if (!phone)
        row.append(
          el('span', 'sep'),
          action(cloud ? '清除本次记录' : '退出本机授权', () => send('reauth'), 'small-action', 'rotate')
        );
      content.append(row);
    }
  }
  function errorState(d) {
    current = { ...d, id: d.id || current.id, stage: d.stage === 'expired' ? 'expired' : 'failed' };
    const expired = d.stage === 'expired';
    base('一键领取外卖券', expired ? '已过期' : '未完成', 'bad');
    showIcon(expired ? 'clock' : 'hint', 'bad');
    subtitle(
      expired
        ? mobile
          ? '本次授权已过期'
          : '二维码已过期'
        : d.code === 'RESULT'
          ? '暂未确认领券结果'
          : '本次领券未完成',
      expired
        ? mobile
          ? '请重新获取授权链接，完成后返回本页。'
          : '旧二维码已停止使用，重新获取后请尽快扫码。'
        : d.error || '网络连接暂时中断，请刷新状态。'
    );
    if (d.code === 'PAIR' || (phone && d.code === 'RELOAD')) {
      content.append(el('p', 'demo-hint', '请在电脑端重新打开「手机领券」进行配对。'));
      return;
    }
    if (d.code === 'RELOAD') content.append(action('刷新页面', () => location.reload(), 'primary'));
    else if (d.code === 'BUSY') content.append(action('返回首页', () => send('cancel'), 'primary'));
    else if (['OTHER', 'NETWORK', 'STALE'].includes(d.code)) {
      content.append(action('重新查询状态', refresh, 'primary', 'rotate'));
      if (d.code === 'OTHER' && d.canCancelWaiting && !phone && !demo) {
        content.append(
          action('原页面已关闭，取消旧的等待', () => send('cancel-waiting'), 'small-action muted')
        );
      }
      if (phone && d.code === 'NETWORK')
        content.append(el('p', 'demo-hint', '若配对超过 15 分钟，请在电脑上重新开启手机领券。'));
    } else if (d.code === 'RETRY' && phone) {
      content.append(el('p', 'demo-hint', '请在电脑上打开常见问题，退出本机授权，再回手机重新领取。'));
    } else if (d.code === 'RETRY')
      content.append(action('重新授权', () => send('reauth', true), 'primary', 'rotate'));
    else if (d.code === 'RESULT') content.append(action('返回首页', () => send('cancel'), 'primary'));
    else
      content.append(
        action(
          expired ? (mobile ? '重新获取授权' : '重新获取二维码') : '重新尝试',
          () => send('prepare-claim', false, d.renewId),
          'primary',
          'rotate'
        )
      );
    if (!['OTHER', 'NETWORK', 'STALE', 'RELOAD', 'BUSY', 'RESULT'].includes(d.code))
      content.append(action('返回首页', () => send('cancel'), 'small-action muted'));
  }
  function later(ms = 3000) {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refresh, ms);
  }
  function apply(d) {
    const same = current.stage === d.stage && current.id === d.id && current.url === d.url;
    if (d.stage === 'waiting') {
      d.deadline ??= d.expiresAt;
      if (same && Number.isFinite(current.deadline)) d.deadline = Math.min(d.deadline, current.deadline);
      if (!Number.isFinite(d.deadline) || d.deadline <= Date.now()) {
        autoLaunch = false;
        return errorState({ stage: 'expired', id: d.id, renewId: d.id });
      }
    }
    current = d;
    notice();
    retry = 0;
    if (!['preparing', 'waiting'].includes(d.stage)) autoLaunch = false;
    if (same && d.stage === 'waiting' && $('remaining') && $('renewAuth')) {
      content.classList.remove('check-pending');
      countdown();
      later();
      return;
    }
    switch (d.stage) {
      case 'idle':
        home();
        break;
      case 'preparing':
        loading(mobile ? '正在获取授权链接' : '正在生成专属二维码', '请稍候，准备好后会自动显示。');
        later(1500);
        break;
      case 'waiting':
        waiting(d);
        later();
        break;
      case 'authorized':
        send('issue');
        return;
      case 'issuing':
        loading('正在领取优惠券', '已确认授权，正在等待领券回执。');
        later(1700);
        break;
      case 'resetting':
        loading('正在结束本次操作', '请稍候。');
        later(1000);
        break;
      case 'done':
        result(d.receipt);
        break;
      default:
        errorState(d);
    }
    if (!same && d.stage !== 'idle') showCard();
  }
  async function refresh() {
    if (reading || writing) return;
    const request = new AbortController();
    reading = request;
    const start = revision;
    try {
      const d = await api(current.stage === 'waiting' ? 'auth-status' : 'status', undefined, request);
      if (reading === request && !writing && start === revision) apply(d);
    } catch (e) {
      if (reading !== request || writing || start !== revision) return;
      if (['OTHER', 'RELOAD'].includes(e.code)) {
        errorState({ code: e.code, error: e.message, canCancelWaiting: e.canCancelWaiting });
        return;
      }
      if (++retry <= 3 && current.stage === 'waiting' && current.deadline > Date.now()) {
        notice('网络暂时不稳定，正在重连…');
        later(3000);
      } else
        errorState({
          code: 'NETWORK',
          error: cloud
            ? '暂时无法连接，服务可能正在唤醒，请稍后查询状态。'
            : '与本机服务的连接已中断，请确认服务正在运行，再查询状态。',
        });
    } finally {
      if (reading === request) reading = null;
    }
  }
  function stopReading() {
    reading?.abort();
    reading = null;
    clearTimeout(resumeTimer);
    clearTimeout(refreshTimer);
  }
  async function send(op, restart = false, renewId) {
    if (writing) return;
    stopReading();
    clearInterval(tick);
    writing = true;
    revision++;
    const id = current.id;
    if (op === 'prepare-claim') {
      autoLaunch = mobile;
      loading(
        renewId
          ? mobile || previewPhone
            ? '正在重新获取授权'
            : '正在更换二维码'
          : demo
            ? previewPhone
              ? '正在模拟唤起美团'
              : '正在生成演示码'
            : '正在准备领券',
        demo ? '不需要实际登录。' : cloud ? '正在获取你的专属授权，请稍候。' : '正在检查本机授权，请稍候。'
      );
      showCard();
    }
    if (op === 'issue' || op === 'confirm') {
      loading(
        demo ? '正在模拟领券' : '正在领取优惠券',
        demo ? '正在汇总两路示例结果…' : '已确认授权，正在等待领券回执。'
      );
      showCard();
    }
    if (op === 'cancel' || op === 'cancel-waiting' || op === 'reauth')
      loading(op === 'reauth' ? '正在退出授权' : '正在返回首页', '请稍候。');
    current = { stage: 'working', id };
    try {
      const answer = await api(op, {
        id,
        consent: op === 'prepare-claim',
        renewId,
        confirmCancel: op === 'cancel-waiting',
      });
      writing = false;
      if (restart) {
        current = answer;
        return send('prepare-claim');
      }
      if (op === 'issue' && answer.stage === 'authorized') {
        return errorState({ code: 'RESULT', id, error: '未能确认领券结果，请先在美团核对红包卡券。' });
      }
      apply(answer);
      if (op === 'reauth')
        notice(cloud ? '本次记录已清除，再次领取需要本人授权。' : '已退出本机授权。下次领取需重新扫码。');
    } catch (e) {
      writing = false;
      autoLaunch = false;
      if (renewId && ['BUSY', 'STALE'].includes(e.code)) {
        await refresh();
        if (current.stage === 'waiting' && e.code === 'BUSY')
          notice('请稍等几秒再换新授权，当前进度已保留。');
        return;
      }
      if (['OTHER', 'STALE', 'RELOAD', 'BUSY', 'LOGOUT'].includes(e.code))
        errorState({ code: e.code, error: e.message, canCancelWaiting: e.canCancelWaiting });
      else {
        errorState({ code: 'NETWORK', error: '网络中断，暂时无法确认进度。请先查询状态，避免重复领取。' });
      }
    }
  }
  $('claimBtn').onclick = () => send('prepare-claim');
  function modal(type) {
    openApp.stop();
    const rules = type === 'rules';
    $('modal-title').textContent = rules ? '活动规则与隐私' : '常见问题';
    const rows = rules
      ? [
          [
            '谁可以领取？',
            '本工具仅供本人使用。使用个人版需有有效的美团账号。每人限一个账号，不支持批量领券。',
          ],
          [
            '如何发券？',
            cloud
              ? '每次领取使用独立会话，经 WorkBuddy 发布的美团生活助手组件发起授权。请本人核对美团 App 上的应用与权限，确认后自动请求一次领券。'
              : '点击领取后，本机通过 WorkBuddy 发布的美团生活助手请求授权。请在美团 App 内核对权限。已授权时可直接请求一次领券。',
          ],
          [
            '金额与有效期',
            '往期示例不代表本次资格或额度。优惠券能否叠加、适用商户、门槛及有效期，以美团账户和订单结算页为准。',
          ],
          [
            '账号与隐私',
            cloud
              ? '请勿给本站提供密码或验证码。授权由部署在 Render 的服务端组件临时处理，每次独立存放。操作结束后清理临时目录，结果在服务内存保留最多 15 分钟。可随时清除本次记录，请勿转发授权二维码。'
              : '本页不要求填写密码、手机号、短信验证码或 Cookie。组件会在电脑上保存授权状态。请勿转发二维码，使用公用电脑时请及时退出。',
          ],
        ]
      : [
          [
            '二维码怎么扫？',
            '电脑端请用本人的美团 App 扫一扫。手机端点击领取后会尝试唤起美团。若浏览器拦截，请点“打开美团 App 登录”。本人确认后回到本页即可。',
          ],
          [
            '授权页卡住或提示链接已过期怎么办？',
            '返回本页，等系统核对进度。如果仍在等待，点「重新获取授权」或「换一张二维码」。用新的链接或二维码确认即可，无需刷新整个页面。',
          ],
          [
            '为什么没有出现二维码？',
            cloud
              ? '手机端优先打开本次美团授权，也可以展开二维码。电脑端请等准备完成。'
              : '本机已有有效授权时，会跳过扫码并直接请求领券。授权失效后会提示重新扫码。',
          ],
          [
            '为什么只领到一部分？',
            '页面只展示美团生活助手实际返回的优惠。渠道、地区、商户和用户资格都会影响结果。',
          ],
          ['在哪里查券？', '打开美团 App，在“我的”中查看红包卡券。页面只展示本次回执中提供的明细。'],
          [
            '怎么清除登录状态？',
            cloud
              ? '点击清除本次记录。撤销平台授权请在美团 App 内管理。'
              : '使用电脑端常见问题里的退出按钮清除本机授权状态。如需撤销平台授权，请在美团 App 内管理。',
          ],
        ];
    const box = $('modal-body');
    box.replaceChildren();
    if (demo)
      box.append(
        el(
          'p',
          'demo-hint',
          '这里是离线演示。用页脚的流程按钮可切换电脑扫码和手机唤起两种方式，无需使用真实账号。'
        )
      );
    for (const [t, p] of rows) box.append(el('h3', '', t), el('p', '', p));
    if (rules && !demo) {
      const a = el('p', 'result-note');
      for (const [t, u] of agreements) a.append(link(t, u));
      box.append(a);
    }
    if (!demo && !phone && ['idle', 'done', 'expired', 'failed'].includes(current.stage))
      box.append(
        action(
          cloud ? '清除本次记录' : '退出本机授权',
          () => {
            $('modal').close();
            send('reauth');
          },
          'small-action',
          'rotate'
        )
      );
    $('modal').showModal();
  }
  $('rules').onclick = () => modal('rules');
  $('help').onclick = () => modal('help');
  $('understood').onclick = $('close').onclick = () => $('modal').close();
  $('modal').onclick = (e) => {
    if (e.target === $('modal')) {
      const b = $('modal').getBoundingClientRect();
      if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom)
        $('modal').close();
    }
  };
  if (demo) {
    $('disclosure').textContent = '优惠门槛、适用商户与叠加规则以订单结算页为准';
    demoFlow(previewPhone);
    $('phone').hidden = false;
    $('phoneSep').hidden = false;
    $('phone').onclick = () => {
      if (writing || reading) return;
      demoFlow(!previewPhone);
      if (current.stage === 'waiting') {
        waiting(current);
        later();
      } else if (current.stage === 'idle') home();
      else send('cancel');
    };
  } else {
    $('disclosure').append('点击领取即同意美团 Skill ');
    for (const [t, u] of agreements) $('disclosure').append(link(t, u));
  }
  function onLeave() {
    openApp.leave();
    autoLaunch = false;
    if (current.stage === 'waiting') content.classList.add('check-pending');
    if (['waiting', 'issuing', 'preparing', 'resetting'].includes(current.stage)) stopReading();
  }
  function onReturn() {
    if (document.hidden || !['waiting', 'issuing', 'preparing', 'resetting'].includes(current.stage))
      return;
    stopReading();
    openApp.stop();
    if (current.stage === 'waiting') {
      if (Date.now() >= current.deadline) countdown();
      const tip = $('appHint');
      if (tip) tip.textContent = '正在核对进度。若美团页面卡住或提示过期，可在下方重新获取授权。';
    }
    resumeTimer = setTimeout(refresh, 60);
  }
  document.addEventListener('visibilitychange', () => (document.hidden ? onLeave() : onReturn()));
  window.addEventListener('pagehide', onLeave);
  window.addEventListener('blur', openApp.leave);
  window.addEventListener('pageshow', onReturn);
  window.addEventListener('focus', onReturn);
  window.addEventListener('online', onReturn);
  let pairCheck,
    pairRead = 0;
  function pairLabel(mode) {
    $('phone').textContent =
      mode === 'connected' ? '手机已连接' : mode === 'scan' || mode === 'pending' ? '查看配对' : '手机领券';
  }
  async function pairDialog(op = 'info') {
    const dlg = $('modal'),
      box = $('modal-body');
    if (!dlg.open) {
      box.replaceChildren(el('p', '', '正在检查配对状态…'));
      dlg.showModal();
    }
    $('modal-title').textContent = '手机领券';
    clearTimeout(pairCheck);
    const seq = ++pairRead;
    if (op !== 'info') for (const btn of box.querySelectorAll('button')) btn.disabled = true;
    try {
      const response = await api('phone/' + op, op === 'info' ? undefined : { trusted: op === 'start' });
      if (seq !== pairRead) {
        if (op !== 'info') updatePairLabel();
        return;
      }
      pairLabel(response.mode);
      if (!dlg.open) return;
      if (response.mode === 'off') {
        box.replaceChildren(
          el('h3', '', '用手机打开同一个领券页'),
          el(
            'p',
            '',
            '手机和电脑须连接同一个可信的家庭 Wi-Fi。开启后，用手机相机扫描配对码，在手机浏览器内点“立即领取”即可尝试唤起美团。'
          ),
          el(
            'p',
            'demo-hint',
            '局域网 HTTP 传输未加密。配对手机可用本机已授权的美团账号领券，请勿转发或在公共网络开启。仅限一台手机，配对后 15 分钟自动断开。'
          )
        );
        if (['working', 'waiting', 'issuing', 'preparing', 'authorized'].includes(current.stage))
          box.append(el('p', 'result-note', '请先在电脑完成或取消当前操作，再开启手机访问。'));
        else box.append(action('在可信 Wi-Fi 上开启', () => pairDialog('start'), 'primary', 'scan'));
        return;
      }
      let last = box.querySelector('[data-pair-mode]');
      if (!last || last.dataset.pairMode !== response.mode) {
        last = el('div');
        last.dataset.pairMode = response.mode;
        box.replaceChildren(last);
        if (response.mode === 'scan') {
          const q = el('div', 'qr');
          const cv = qrCanvas(response.url);
          cv.setAttribute('aria-label', '一次性手机配对码，仅限本人手机扫描');
          q.append(cv);
          last.append(
            el('h3', '', '用本人手机的相机扫码'),
            el('p', '', '在手机的系统浏览器中打开配对页。请保持电脑运行，配对码仅限本人使用。'),
            q
          );
        } else if (response.mode === 'connected')
          last.append(
            el('h3', '', '本人手机已配对'),
            el('p', '', '请在手机领券页点“立即领取”，确认后返回手机浏览器。用完可在这里提前结束连接。')
          );
        else last.append(el('p', '', '配对码显示在开启配对的电脑标签页。'));
        const remaining = el('p', 'desc clock');
        remaining.id = 'pairClock';
        last.append(
          remaining,
          action('结束手机访问', () => pairDialog('stop'), 'small-action')
        );
      }
      const n = Math.ceil(response.left / 1000);
      $('pairClock').textContent =
        (response.mode === 'connected' ? '访问剩余 ' : '配对码剩余 ') +
        Math.floor(n / 60) +
        ':' +
        String(n % 60).padStart(2, '0');
      pairCheck = setTimeout(() => pairDialog('info'), 2000);
    } catch (e) {
      if (seq === pairRead)
        box.replaceChildren(el('p', '', e.code ? e.message : '无法连接电脑上的配对服务，请重试。'));
    }
  }
  $('modal').addEventListener('close', () => {
    clearTimeout(pairCheck);
    pairRead++;
    $('modal-body').replaceChildren();
  });
  let pairLabelTimer;
  function updatePairLabel() {
    clearTimeout(pairLabelTimer);
    if (cloud || phone || demo || mobile) return;
    api('phone/info')
      .then((x) => {
        pairLabel(x.mode);
        if (x.mode !== 'off') pairLabelTimer = setTimeout(updatePairLabel, Math.min(x.left + 1000, 15000));
      })
      .catch(() => {});
  }
  async function init() {
    if (cloud) {
      $('caption').textContent = '非美团官方页面 · 服务器临时处理本人授权';
    }
    if (!cloud && !phone && !demo && !mobile) {
      $('phone').hidden = false;
      $('phoneSep').hidden = false;
      $('phone').onclick = () => pairDialog();
      updatePairLabel();
      $('modal').addEventListener('close', updatePairLabel);
    }
    if (phone) {
      const value = new URLSearchParams(location.hash.slice(1)).get('pair');
      if (value) {
        history.replaceState(null, '', location.pathname);
        try {
          await api('phone/join', { pair: value });
        } catch (e) {
          errorState({ code: 'PAIR', error: e.code ? e.message : '手机配对失败，请确认在同一可信网络。' });
          return;
        }
      }
      $('caption').textContent = '手机临时访问 · 使用本机授权 · 请保持电脑运行';
    }
    refresh();
  }
  init();
})();
