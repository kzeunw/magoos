// Everything the game remembers lives in localStorage on this device.

const KEY = 'know-the-globe:v1';
const MIN = 60e3, DAY = 864e5;

// Strength 0–7. The wait before the next review grows with every clean recall.
export const WAIT = [0, 10 * MIN, 1 * DAY, 3 * DAY, 7 * DAY, 16 * DAY, 35 * DAY, 90 * DAY];
export const MASTERED = 5;
export const level = (r) => (!r || !r.n ? 0 : r.s >= MASTERED ? 3 : r.s >= 3 ? 2 : 1); // new, learning, familiar, mastered

export const DEFAULTS = {
  deck: 'world', mode: 'name', session: 'learn', newPer: 10,
  groups: { world: ['AF', 'AS', 'EU', 'NA', 'SA', 'OC'], us: ['NE', 'MW', 'SO', 'WE'] },
  status: ['U', 'O', 'S', 'D'], shape: 'any', excluded: { world: [], us: [] },
  showFlag: false, showName: false, showStar: false, blurNames: true,
  strict: false, retype: true, autoNext: true, fly: true, theme: 'auto',
};

export class Store {
  constructor(storage = globalThis.localStorage) {
    this.storage = storage;
    let d = {};
    try { d = JSON.parse(storage?.getItem(KEY)) || {}; } catch { /* corrupted or blocked: start clean */ }
    this.load(d);
  }

  load(d) {
    this.settings = { ...DEFAULTS, ...d.settings, groups: { ...DEFAULTS.groups, ...d.settings?.groups }, excluded: { ...DEFAULTS.excluded, ...d.settings?.excluded } };
    this.records = d.records || {};
    this.hooks = d.hooks || {};
    this.best = d.best || {};
  }

  save() {
    try { this.storage?.setItem(KEY, JSON.stringify(this.dump())); } catch { /* private mode: play on without saving */ }
  }

  dump() { return { settings: this.settings, records: this.records, hooks: this.hooks, best: this.best }; }

  set(k, v) { this.settings[k] = v; this.save(); }

  key(deck, mode, id) { return `${deck}.${mode}.${id}`; }
  rec(deck, mode, id) { return this.records[this.key(deck, mode, id)]; }

  /** Records the first answer an item gets in a session; that is the honest measure of recall. */
  grade(deck, mode, id, { ok, hinted, ms, guess }, now = Date.now()) {
    const k = this.key(deck, mode, id);
    const r = (this.records[k] ??= { s: 0, d: 0, n: 0, c: 0, m: 0 });
    const first = r.n === 0;
    r.n++; r.t = now;
    if (ok && !hinted) {
      r.c++;
      if (first) r.s = ms < 6000 ? 3 : 2; // already knew it: skip the baby steps
      else if (now >= r.d || r.s < 2) r.s = Math.min(7, Math.max(2, r.s + 1));
      else { this.save(); return r; } // answered before it was due: no credit, no change
    } else {
      r.s = ok ? Math.max(1, Math.min(r.s, 2)) : Math.max(1, Math.floor(r.s / 2));
      if (!ok) r.m++;
      if (guess) { r.w ??= {}; r.w[guess] = (r.w[guess] || 0) + 1; }
    }
    r.d = now + WAIT[r.s];
    if (!ok || hinted) r.d = now + WAIT[1];
    this.save();
    return r;
  }

  /** Called once a missed item has been recalled enough times within the session. */
  relearned(deck, mode, id, now = Date.now()) {
    const r = this.rec(deck, mode, id);
    if (!r) return;
    r.s = Math.max(2, r.s);
    r.d = now + WAIT[2];
    this.save();
  }

  setHook(deck, id, text) {
    const k = `${deck}.${id}`;
    if (text.trim()) this.hooks[k] = text.trim(); else delete this.hooks[k];
    this.save();
  }
  hook(deck, id) { return this.hooks[`${deck}.${id}`] || ''; }

  resetProgress() { this.records = {}; this.best = {}; this.save(); }
}
