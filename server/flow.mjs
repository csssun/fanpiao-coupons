import { randomUUID } from 'node:crypto';
import { ClaimError } from './assistant.mjs';

// One local OS user, one active authorization. No session database shared between people.
export class ClaimFlow {
  constructor(provider, now = () => Date.now()) {
    this.provider = provider;
    this.now = now;
    this.active = null;
    this.nextTry = 0;
    this.quietUntil = 0;
    this.lastLogout = 0;
  }
  cleanup() {
    const t = this.active;
    if (!t) return;
    if ((t.stage === 'waiting' || t.stage === 'authorized') && this.now() >= t.expiresAt) {
      t.stage = 'expired';
      delete t.url;
      t.controller.abort();
      t.purge = this.now() + 30000;
    } else if (t.purge && t.purge <= this.now()) this.active = null;
  }
  owned(owner) {
    this.cleanup();
    const t = this.active;
    if (t && t.owner !== owner) {
      if (['done', 'failed', 'expired'].includes(t.stage)) return null;
      throw new ClaimError('OTHER', 409);
    }
    return t;
  }
  status(owner) {
    const t = this.owned(owner);
    if (!t) return { stage: 'idle' };
    const base = { stage: t.stage, id: t.id };
    if (t.stage === 'waiting')
      return { ...base, url: t.url, expiresAt: t.expiresAt, serverNow: this.now() };
    if (t.stage === 'failed') return { ...base, error: t.error.message, code: t.error.code };
    if (t.stage === 'done') return { ...base, receipt: t.receipt };
    return base;
  }
  fail(t, e) {
    if (t !== this.active || t.stage === 'expired' || t.controller.signal.aborted) return;
    const error = e instanceof ClaimError ? e : new ClaimError('SERVICE', 502);
    delete t.url;
    t.stage = 'failed';
    t.error = error;
    t.purge = this.now() + 90000;
    if (error.code === 'BUSY') this.quietUntil = this.now() + 60000;
    if (error.code === 'RESULT') this.quietUntil = this.now() + 30000;
  }
  async prepare(owner, input) {
    if (input?.consent !== true) throw new ClaimError('CONFIRM');
    const old = this.owned(owner);
    if (old && !['failed', 'expired'].includes(old.stage)) return this.status(owner);
    if (this.now() < Math.max(this.nextTry, this.quietUntil)) throw new ClaimError('BUSY', 429);
    this.nextTry = this.now() + 2500;
    const t = { owner, id: randomUUID(), stage: 'preparing', controller: new AbortController() };
    this.active = t;
    try {
      const p = await this.provider.prepare(t.controller.signal);
      if (this.active !== t || t.controller.signal.aborted) throw new ClaimError('CANCELLED');
      t.expiresAt = this.now() + this.provider.ttl;
      if (p.authorized === true) t.stage = 'authorized';
      else {
        t.stage = 'waiting';
        t.url = p.url;
        if (Number.isFinite(p.expiresAt) && p.expiresAt > 0)
          t.expiresAt = Math.min(t.expiresAt, p.expiresAt);
        if (t.expiresAt <= this.now()) {
          this.cleanup();
          return this.status(owner);
        }
        // Exactly one long-running native wait. HTTP status checks do not start extra polls.
        t.pending = this.wait(t);
      }
    } catch (e) {
      this.fail(t, e);
    }
    return this.status(owner);
  }
  async wait(t) {
    try {
      const answer = await this.provider.wait(t.controller.signal);
      this.cleanup();
      if (this.active !== t || t.controller.signal.aborted || t.stage !== 'waiting') return;
      if (answer?.authorized !== true) throw new ClaimError('LOGIN', 403);
      t.stage = 'authorized';
      delete t.url;
      t.expiresAt = this.now() + 120000;
    } catch (e) {
      this.fail(t, e);
    }
  }
  async issue(owner, id) {
    const t = this.owned(owner);
    if (!t || t.id !== id || !['authorized', 'issuing', 'done'].includes(t.stage))
      throw new ClaimError('STALE', 409);
    if (t.stage !== 'authorized') return this.status(owner);
    t.stage = 'issuing';
    try {
      const data = await this.provider.issue(t.controller.signal);
      if (this.active !== t || t.controller.signal.aborted) throw new ClaimError('CANCELLED');
      t.receipt = data;
      t.stage = 'done';
      t.purge = this.now() + 15 * 60 * 1000;
    } catch (e) {
      this.fail(t, e);
    }
    return this.status(owner);
  }
  async reset(owner, id, logout = false) {
    const t = this.owned(owner);
    if (t && (id !== t.id || ['issuing', 'preparing', 'resetting'].includes(t.stage)))
      throw new ClaimError('STALE', 409);
    if (!t && id && this.active && this.active.owner !== owner) throw new ClaimError('STALE', 409);
    if (!t && !logout) return { stage: 'idle' };
    const entry = t || { owner, id: randomUUID(), controller: new AbortController() };
    if (logout && this.lastLogout && this.now() - this.lastLogout < 3000) throw new ClaimError('BUSY', 429);
    this.active = entry;
    entry.stage = 'resetting';
    delete entry.url;
    delete entry.purge;
    entry.controller.abort();
    try {
      if (entry.pending) await entry.pending;
      if (logout) {
        this.lastLogout = this.now();
        await this.provider.logout();
      }
    } finally {
      if (this.active === entry) this.active = null;
    }
    return { stage: 'idle' };
  }
  close() {
    this.active?.controller.abort();
    this.active = null;
  }
}
