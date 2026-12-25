// Session engine: decides what to ask next. No DOM in here.
import { level } from './store.js';

export function shuffle(a, rnd = Math.random) {
  a = a.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

const RANK = { U: 0, O: 0, S: 1, D: 2, E: 3, X: 4 };

/** New items arrive region by region, well-known ones first, so neighbours are learned together. */
export function introOrder(items) {
  const region = (e) => `${e.groups[0]}/${e.sub || ''}`;
  const order = new Map();
  for (const e of items) if (!order.has(region(e))) order.set(region(e), order.size);
  return items.slice().sort((a, b) => RANK[a.status] - RANK[b.status] || order.get(region(a)) - order.get(region(b)) || a.at[0] - b.at[0]);
}

/** What a session of this type would contain right now. */
export function plan(items, type, { store, deck, mode, newPer }, now = Date.now()) {
  if (type === 'test') return { ids: items, due: 0, fresh: 0 };
  const rec = (e) => store.rec(deck, mode, e.id);
  if (type === 'weak') {
    const weak = items.filter((e) => { const r = rec(e); return r && r.m > 0 && level(r) < 3; })
      .sort((a, b) => rec(a).s - rec(b).s || rec(b).m / rec(b).n - rec(a).m / rec(a).n);
    return { ids: weak.slice(0, 20), due: weak.length, fresh: 0 };
  }
  const due = items.filter((e) => rec(e)?.n && rec(e).d <= now).sort((a, b) => rec(a).d - rec(b).d);
  const fresh = introOrder(items.filter((e) => !rec(e)?.n));
  const reviews = due.slice(0, 30);
  const intro = fresh.slice(0, reviews.length >= 25 ? Math.min(5, newPer) : newPer);
  return { ids: [...reviews, ...intro], due: due.length, fresh: intro.length };
}

export class Session {
  constructor({ items, type, store, deck, mode }, rnd = Math.random) {
    Object.assign(this, { type, store, deck, mode });
    this.queue = shuffle(items, rnd).map((e) => ({ e, need: 0, asked: 0 }));
    this.total = this.queue.length;
    this.results = new Map(); // id -> 'clean' | 'hint' | 'miss' (first attempt)
    this.guesses = new Map(); // id -> what was named instead
    this.streak = 0;
    this.bestStreak = 0;
    this.started = Date.now();
  }

  get repeats() { return this.type !== 'test'; }
  get current() { return this.queue[0]; }
  get left() { return this.queue.length; }
  get done() { return this.total - new Set(this.queue.map((q) => q.e.id)).size; }

  answer({ ok, hinted = false, ms = 0, guess = null }) {
    const q = this.queue.shift();
    const id = q.e.id;
    q.asked++;
    if (!this.results.has(id)) {
      this.results.set(id, ok ? (hinted ? 'hint' : 'clean') : 'miss');
      if (guess) this.guesses.set(id, guess);
      this.store.grade(this.deck, this.mode, id, { ok, hinted, ms, guess });
    }
    this.streak = ok && !hinted ? this.streak + 1 : 0;
    this.bestStreak = Math.max(this.bestStreak, this.streak);
    if (!this.repeats) return;
    if (!ok) { q.need = 2; this.#requeue(q, 3); }
    else if (hinted) { q.need = 1; this.#requeue(q, 4); }
    else if (q.need > 1) { q.need--; this.#requeue(q, 7); }
    else if (q.need === 1) { q.need = 0; this.store.relearned(this.deck, this.mode, id); }
  }

  #requeue(q, gap) { this.queue.splice(Math.min(gap, this.queue.length), 0, q); }

  score() {
    const v = [...this.results.values()];
    const clean = v.filter((x) => x === 'clean').length, hinted = v.filter((x) => x === 'hint').length;
    return { asked: v.length, clean, hinted, missed: v.length - clean - hinted, pct: v.length ? Math.round((clean + hinted * 0.5) / v.length * 100) : 0, ms: Date.now() - this.started };
  }
}
