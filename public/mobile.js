// A deep link can only wrap the authorization for this attempt, never arbitrary page input.
(function (root) {
  'use strict';
  function authTarget(raw) {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.port || u.username || u.password || u.hash || u.href.length > 1800)
      throw Error('无效的授权地址');
    if (
      (u.hostname === 'dpurl.cn' && /^\/[A-Za-z0-9_-]{4,80}$/.test(u.pathname) && !u.search) ||
      (u.hostname === 'passport.meituan.com' &&
        ['/useraccount/agentauth', '/api/account/userauth/redirect'].includes(u.pathname))
    )
      return u.href;
    throw Error('授权地址不在允许范围内');
  }
  function isMobile(nav) {
    return (
      !!nav.userAgentData?.mobile ||
      /Android|iPhone|iPod|iPad|IEMobile|Mobile/i.test(nav.userAgent) ||
      (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1)
    );
  }
  function toScheme(url) {
    return 'imeituan://www.meituan.com/web?url=' + encodeURIComponent(authTarget(url));
  }
  function controller(env) {
    let timer = null,
      away = false,
      enabled = false;
    function stop() {
      enabled = false;
      env.clear(timer);
      timer = null;
    }
    function leave() {
      away = true;
      stop();
    }
    function launch(url) {
      const destination = toScheme(url);
      stop();
      if (env.hidden()) return;
      away = false;
      enabled = true;
      timer = env.set(() => {
        if (!away && !env.hidden() && enabled) {
          stop();
          env.fallback(authTarget(url));
        }
      }, 2500);
      try {
        env.visit(destination);
      } catch {
        stop();
        env.fallback(authTarget(url));
      }
    }
    return { launch, leave, stop };
  }
  root.FanpiaoMobile = { isMobile, authTarget, toScheme, controller };
})(typeof window === 'undefined' ? globalThis : window);
