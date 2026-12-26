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
  function insideMeituan(nav) {
    return /(?:^|[\s;(])(?:meituan|meituanapp|com\.sankuai\.meituan)(?:[\s/;)\d]|$)/i.test(
      nav.userAgent || ''
    );
  }
  function controller(env) {
    let timer = null,
      version = 0;
    function stop() {
      version++;
      env.clear(timer);
      timer = null;
    }
    function launch(url, web = false) {
      const target = authTarget(url);
      if (env.hidden() || timer !== null) return false;
      const id = ++version;
      // Some mobile browsers remain visible during a successful handoff. A timer can
      // update the hint, but must never navigate to the same authorization a second time.
      timer = env.set(() => {
        if (version !== id) return;
        stop();
        if (!env.hidden()) env.hint();
      }, 2500);
      try {
        env.visit(web || env.inside ? target : toScheme(target));
        return true;
      } catch {
        stop();
        env.hint();
        return false;
      }
    }
    return { launch, leave: stop, stop };
  }
  root.FanpiaoMobile = { isMobile, insideMeituan, authTarget, toScheme, controller };
})(typeof window === 'undefined' ? globalThis : window);
