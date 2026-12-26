// Standalone demonstration, no fetch calls and no connection to the local account.
// This object is never initialized in personal mode.
window.createPreview = () => {
  const key = 'fanpiao.demo.1',
    delay = (ms) => new Promise((r) => setTimeout(r, ms));
  let item = { stage: 'idle' };
  try {
    const old = JSON.parse(sessionStorage.getItem(key));
    if (old?.demo === true) item = old;
  } catch {}
  const save = (v) => {
    item = { ...v, demo: true };
    try {
      sessionStorage.setItem(key, JSON.stringify(item));
    } catch {}
    return { ...item, serverNow: Date.now() };
  };
  function state() {
    if (item.stage === 'waiting' && Date.now() >= item.expiresAt)
      return save({ stage: 'expired', id: item.id });
    return { ...item, serverNow: Date.now() };
  }
  return async (op, data) => {
    if (op === 'prepare-claim') {
      await delay(460);
      const renewing = item.stage === 'waiting' && data?.renewId === item.id;
      if (!renewing && item.stage !== 'idle' && item.stage !== 'expired') return state();
      const id = Date.now().toString(36);
      return save({
        stage: 'waiting',
        id,
        url: 'FANPIAO PREVIEW ONLY - NO ACCOUNT OR LOGIN - ' + id,
        expiresAt: Date.now() + 300000,
      });
    }
    if (op === 'cancel' || op === 'reauth') return save({ stage: 'idle' });
    if (op === 'confirm' && state().stage === 'waiting') return save({ stage: 'authorized', id: item.id });
    if (op === 'issue' && item.stage === 'authorized') {
      await delay(740);
      return save({
        stage: 'done',
        id: item.id,
        receipt: {
          state: 'won',
          count: 2,
          channels: [
            { label: '主活动', state: 'won', count: 1 },
            { label: '专属活动', state: 'won', count: 1 },
          ],
          coupons: [
            { name: '外卖红包 · 主活动', discount: '满40元减20元', period: '演示券，无法核销' },
            { name: '外卖红包 · 专属活动', discount: '满30元减14元', period: '演示券，无法核销' },
          ],
        },
      });
    }
    return state();
  };
};
