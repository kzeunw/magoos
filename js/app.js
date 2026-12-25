import { Atlas } from './map.js';
import { Judge, hint } from './answers.js';
import { Store, level } from './store.js';
import { Session, plan } from './session.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k) => k != null)); return n; };
const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const plural = (n, one, many = one + 's') => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

const GROUPS = {
  world: { AF: 'Africa', AS: 'Asia', EU: 'Europe', NA: 'North America', SA: 'South America', OC: 'Oceania' },
  us: { NE: 'Northeast', MW: 'Midwest', SO: 'South', WE: 'West' },
};
const STATUS = { U: 'UN members', O: 'UN observers', S: 'Other states', D: 'Dependent territories', X: 'Uninhabited specks', E: 'Suggested extras' };
const STATUS_ONE = { U: 'UN member state', O: 'UN observer state', S: 'State outside the UN', D: 'Dependent territory', X: 'Uninhabited dependency', E: 'Region' };
const PRESETS = [
  ['All states and territories', 'UOSD'], ['All plus suggested extras', 'UOSDE'],
  ['Sovereign states only', 'UOS'], ['Non-sovereign territories only', 'D'],
  ['UN members and observers', 'UO'], ['Not in the UN', 'SD'], ['Sovereign but outside the UN', 'S'],
  ['Full Wikipedia list, with uninhabited specks', 'UOSDX'],
];
const ICON = {
  name: '<path d="M4 9l11-4 14 4 11-4v22l-11 4-14-4-11 4z" fill="var(--sea)" stroke="var(--coast)"/><path d="M17 11l9 1 4 6-6 7-8-3-2-6z" fill="var(--target)"/>',
  flag: '<path d="M9 4v29" stroke="var(--muted)" stroke-width="2.5"/><path d="M11 6h25v7H11z" fill="var(--right)"/><path d="M11 13h25v6H11z" fill="#fff"/><path d="M11 19h25v6H11z" fill="var(--wrong)"/>',
  capital: '<path d="M4 9l11-4 14 4 11-4v22l-11 4-14-4-11 4z" fill="var(--sea)" stroke="var(--coast)"/><path d="M22 9l2.6 5.8 6.4.7-4.8 4.2 1.4 6.3-5.6-3.3-5.6 3.3 1.4-6.3-4.8-4.2 6.4-.7z" fill="var(--target)"/>',
};
const MODES = {
  name: { title: () => 'Name from the map', prompt: () => (S.deck === 'us' ? 'Which state is this?' : 'Which territory is this?') },
  flag: { title: () => 'Name from the flag', prompt: () => 'Whose flag is this?' },
  capital: { title: () => 'Capital from the map', prompt: () => 'What is its capital?' },
};
const SESSION_HELP = {
  learn: 'Reviews what you are about to forget, then adds a few new places from one region. Misses come back until they stick.',
  test: 'Every selected place once, in random order, scored and timed.',
  weak: 'Only places you have missed before and not mastered yet.',
};
const OPTIONS = [
  ['showFlag', 'Show the flag with the question', 'For the two map modes. You always see it after answering.'],
  ['showName', 'Show the territory’s name in capital mode', 'Off means recalling both from the location alone.'],
  ['showStar', 'Mark the capital’s position in capital mode', ''],
  ['blurNames', 'Blur names printed on flags', 'Many US state flags spell out the answer.'],
  ['retype', 'Retype the answer after a miss', 'Writing it once more helps it stick.'],
  ['strict', 'Require exact spelling', 'Accents and capital letters never matter.'],
  ['autoNext', 'Move on automatically when right', ''],
  ['fly', 'Fly to each place', 'Off keeps the globe where you left it, so you have to find the highlight.'],
];

const store = new Store();
const S = store.settings;
let atlas, data, judge, session, q, view = 'loading', timer, clock, exploreSel, labelsOn = true;
const flags = {};

// ---------- data access ----------
const deckEntries = (deck = S.deck) => data.entries[deck];
const byId = (id, deck = S.deck) => data.index[deck].get(id);
const rec = (e, mode = S.mode) => store.rec(S.deck, mode, e.id);

function flagURL(e, { quiz = false } = {}) {
  const pack = flags[S.deck];
  const id = e.flagOf || e.id;
  const key = quiz && S.blurNames && pack.img[id + '~'] ? id + '~' : id;
  const cache = (pack.url ??= {});
  if (!cache[key]) { const v = pack.img[key]; if (!v) return ''; cache[key] = v[0] === '<' ? URL.createObjectURL(new Blob([v], { type: 'image/svg+xml' })) : v; }
  return cache[key];
}

/** Can this entry be asked in this mode? */
const askable = (e, mode) => (mode === 'capital' ? !!e.capital : mode === 'flag' ? !e.flagOf : true);

function matches(e, { ignoreStatus = false } = {}) {
  if (!e.groups.some((g) => S.groups[S.deck].includes(g))) return false;
  if (S.deck === 'us') return true;
  if (!ignoreStatus && !S.status.includes(e.status)) return false;
  return S.shape === 'any' || (S.shape === 'island' && e.island) || (S.shape === 'locked' && e.locked) || (S.shape === 'tiny' && e.km2 < 1000);
}
const filtered = () => deckEntries().filter((e) => matches(e));
const pool = (mode = S.mode) => filtered().filter((e) => askable(e, mode) && !S.excluded[S.deck].includes(e.id));

// ---------- views ----------
function setView(v) {
  view = v;
  document.body.dataset.view = v;
  $('play').hidden = v !== 'play';
  $('results').hidden = v !== 'results';
  $('exploring').hidden = v !== 'explore';
  $('stage').hidden = true;
  clearTimeout(timer); clearInterval(clock);
  atlas.locatorOn = v === 'play' || v === 'explore';
  atlas.onPick = v === 'explore' ? pickExplore : null;
  atlas.map.getCanvas().style.cursor = '';
  layout();
}

function layout() {
  const small = innerWidth <= 820;
  const side = view === 'home' || view === 'results';
  atlas.setPadding(small
    ? { left: 0, right: 0, top: side ? 0 : 64, bottom: side ? innerHeight * 0.68 : view === 'play' ? $('dock').offsetHeight + 12 : 0 }
    : { left: side ? 440 : 0, right: side ? 0 : 0, top: side ? 0 : 64, bottom: view === 'play' ? $('dock').offsetHeight + 24 : 0 });
}

// ---------- home ----------
function radio(box, value, on) {
  for (const b of box.querySelectorAll('[role=radio]')) {
    const sel = b.dataset.v === value;
    b.setAttribute('aria-checked', sel); b.tabIndex = sel ? 0 : -1;
  }
  if (box.dataset.wired) return;
  box.dataset.wired = 1;
  box.addEventListener('click', (ev) => { const b = ev.target.closest('[role=radio]'); if (b) on(b.dataset.v); });
  box.addEventListener('keydown', (ev) => {
    const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[ev.key]; if (!d) return;
    ev.preventDefault();
    const l = [...box.querySelectorAll('[role=radio]')], n = l[(l.indexOf(document.activeElement) + d + l.length) % l.length];
    on(n.dataset.v); box.querySelector(`[data-v="${n.dataset.v}"]`).focus();
  });
}

function chips(box, defs, selected, onToggle) {
  const focus = document.activeElement?.dataset?.v;
  box.replaceChildren(...defs.map(([v, label, n]) => {
    const b = el('button', { type: 'button' }, label + ' ', el('span', { textContent: n }));
    b.dataset.v = v; b.setAttribute('aria-pressed', selected.includes(v));
    b.onclick = () => onToggle(v);
    return b;
  }));
  if (focus) box.querySelector(`[data-v="${focus}"]`)?.focus();
}
const toggle = (list, v) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

function renderHome() {
  radio($('deck'), S.deck, (v) => { if (v === S.deck) return; S.deck = v; store.save(); useDeck(); atlas.overview(false, pool()); renderHome(); });

  const items = pool();
  $('mode').innerHTML = Object.entries(MODES).map(([k, m]) => {
    const p = pool(k), done = p.filter((e) => level(rec(e, k)) === 3).length;
    return `<button role="radio" data-v="${k}"><svg viewBox="0 0 44 36" fill="none" stroke-width="1.5" aria-hidden="true">${ICON[k]}</svg><b>${m.title()}</b><small>${done} of ${p.length} mastered</small></button>`;
  }).join('');
  radio($('mode'), S.mode, (v) => { S.mode = v; store.save(); renderHome(); });
  radio($('session'), S.session, (v) => { S.session = v; store.save(); renderHome(); });

  const g = GROUPS[S.deck];
  $('h-pool').textContent = S.deck === 'us' ? 'States' : 'Territories';
  const count = (f) => deckEntries().filter(f).length;
  chips($('groups'), Object.entries(g).map(([k, l]) => [k, l, count((e) => e.groups.includes(k) && (S.deck === 'us' || S.status.includes(e.status)))]), S.groups[S.deck], (v) => { S.groups[S.deck] = toggle(S.groups[S.deck], v); store.save(); renderHome(); atlas.overview(false, pool()); });
  $('world-filters').hidden = S.deck === 'us';
  if (S.deck === 'world') {
    chips($('status'), Object.entries(STATUS).map(([k, l]) => [k, l, count((e) => e.status === k && e.groups.some((x) => S.groups.world.includes(x)))]), S.status, (v) => { S.status = toggle(S.status, v); store.save(); renderHome(); });
    const cur = Object.keys(STATUS).filter((k) => S.status.includes(k)).join('');
    const known = PRESETS.some((p) => p[1] === cur);
    $('preset').replaceChildren(...PRESETS.map(([l, v]) => new Option(l, v, false, v === cur)), ...(known ? [] : [new Option('Custom mix', '', true, true)]));
    $('shape').value = S.shape;
  }
  const off = filtered().filter((e) => S.excluded[S.deck].includes(e.id)).length;
  $('edit-list').textContent = off ? `Pick individual places (${off} left out)` : 'Pick individual places';

  // what will this session contain?
  const p = plan(items, S.session, { store, deck: S.deck, mode: S.mode, newPer: S.newPer });
  let help = SESSION_HELP[S.session], label = 'Start';
  if (S.session === 'learn') {
    if (items.length && !p.ids.length) {
      const next = Math.min(...items.map((e) => rec(e)?.d ?? Infinity));
      help = `All caught up. The next review is due ${when(next)}. A full run is good practice meanwhile.`;
    } else label = p.due && p.fresh ? `Start: ${plural(Math.min(p.due, 30), 'review')}, ${p.fresh} new` : p.due ? `Start: ${plural(Math.min(p.due, 30), 'review')}` : `Start: ${p.fresh} new`;
  } else if (S.session === 'test') label = `Start: ${plural(items.length, 'place')}`;
  else if (!p.ids.length) help = 'No weak spots here yet. They appear once you have missed something.';
  else label = `Start: ${plural(p.ids.length, 'weak spot')}`;
  if (!items.length) { help = 'Nothing matches these filters. Turn on a region and a status.'; label = 'Start'; }
  $('session-help').textContent = help;
  $('start').textContent = label;
  $('start').disabled = !p.ids.length;

  const lv = [0, 0, 0, 0]; for (const e of items) lv[level(rec(e))]++;
  const names = ['New', 'Learning', 'Familiar', 'Mastered'];
  $('meter').innerHTML = `<div class="meter-bar" aria-hidden="true">${lv.map((n, i) => (n ? `<i style="flex:${n};background:var(--m${i})"></i>` : '')).join('')}</div><div class="legend">${lv.map((n, i) => `<span><i style="background:var(--m${i})"></i>${names[i]} ${n}</span>`).join('')}</div>`;

  paintMastery(items);
}

function when(t) {
  const h = (t - Date.now()) / 36e5;
  return h < 1 ? `in ${plural(Math.max(1, Math.round(h * 60)), 'minute')}` : h < 24 ? `in ${plural(Math.round(h), 'hour')}` : `in ${plural(Math.round(h / 24), 'day')}`;
}

function paintMastery(items) {
  const on = new Set(items.map((e) => e.id)), c = new Map();
  const m = [0, 1, 2, 3].map((i) => css('--m' + i)), off = css('--land-off');
  for (const e of deckEntries()) if (e.status !== 'E') c.set(e.id, on.has(e.id) ? m[level(rec(e))] : off);
  atlas.tint(c);
  atlas.setPool(deckEntries().filter((e) => e.status !== 'E'));
}

function useDeck() {
  judge = new Judge(deckEntries());
  atlas.setDeck(S.deck, deckEntries());
}

function renderOptions() {
  const box = $('opts');
  box.replaceChildren(...OPTIONS.map(([k, label, note]) => {
    const i = el('input', { type: 'checkbox', checked: S[k] });
    i.onchange = () => { store.set(k, i.checked); if (view === 'home') renderHome(); };
    return el('label', {}, el('span', {}, label, note ? el('small', { textContent: note }) : null), i);
  }));
  const sel = (label, key, opts, conv = String) => {
    const s = el('select', {}, ...opts.map(([v, l]) => new Option(l, v, false, String(S[key]) === String(v))));
    s.onchange = () => { store.set(key, conv(s.value)); if (key === 'theme') applyTheme(); renderHome(); };
    return el('label', {}, el('span', { textContent: label }), s);
  };
  box.append(
    sel('New places per Learn session', 'newPer', [[5, '5'], [10, '10'], [15, '15'], [25, '25']], Number),
    sel('Theme', 'theme', [['auto', 'Match device'], ['dark', 'Dark'], ['light', 'Light']]),
  );
}

function applyTheme() {
  if (S.theme === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = S.theme;
  atlas.retheme();
}

// ---------- territory list ----------
function openList() {
  const ex = new Set(S.excluded[S.deck]);
  const list = filtered();
  const box = $('l-body');
  box.replaceChildren();
  for (const [g, title] of Object.entries(GROUPS[S.deck])) {
    const l = list.filter((e) => e.groups[0] === g).sort((a, b) => a.name.localeCompare(b.name));
    if (!l.length) continue;
    const grid = el('div', { className: 'l-grid' });
    for (const e of l) {
      const i = el('input', { type: 'checkbox', checked: !ex.has(e.id) });
      i.onchange = () => { if (i.checked) ex.delete(e.id); else ex.add(e.id); sync(); };
      const row = el('label', {}, i, el('img', { src: flagURL(e), alt: '', loading: 'lazy' }), el('span', { textContent: e.name }));
      row.dataset.find = `${e.name} ${(e.alt || []).join(' ')}`.toLowerCase();
      grid.append(row);
    }
    box.append(el('div', { className: 'l-group' }, el('h3', { textContent: title }), grid));
  }
  const sync = () => { S.excluded[S.deck] = [...ex]; store.save(); $('l-count').textContent = `${list.filter((e) => !ex.has(e.id)).length} of ${list.length} included`; };
  sync();
  $('l-all').onclick = () => { for (const e of list) ex.delete(e.id); box.querySelectorAll('input').forEach((i) => { i.checked = true; }); sync(); };
  $('l-search').value = '';
  $('l-search').oninput = () => {
    const t = $('l-search').value.trim().toLowerCase();
    for (const gr of box.children) {
      let any = false;
      for (const r of gr.querySelectorAll('label')) { r.hidden = !r.dataset.find.includes(t); any ||= !r.hidden; }
      gr.hidden = !any;
    }
  };
  $('list-dialog').showModal();
}

// ---------- play ----------
function start(ids = null, type = S.session) {
  const items = ids ? ids.map((i) => byId(i)) : plan(pool(), type, { store, deck: S.deck, mode: S.mode, newPer: S.newPer }).ids;
  if (!items.length) return;
  session = new Session({ items, type, store, deck: S.deck, mode: S.mode });
  session.custom = !!ids;
  atlas.tint(new Map());
  atlas.setPool(deckEntries().filter((e) => e.status !== 'E'));
  setView('play');
  $('clock').hidden = type !== 'test';
  const tick = () => { $('clock').textContent = mmss(Date.now() - session.started); };
  tick(); if (type === 'test') clock = setInterval(tick, 1000);
  ask();
}
const mmss = (ms) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const answerText = (e) => (S.mode === 'capital' ? e.capital : e.name);
const field = () => (S.mode === 'capital' ? 'capital' : 'name');

function ask() {
  clearTimeout(timer);
  if (!session.current) return finish();
  const e = session.current.e;
  q = { e, state: 'ask', hints: 0, nudged: false, t0: performance.now(), flagOn: S.showFlag };
  $('dock').dataset.state = 'ask';
  $('verdict').replaceChildren();
  $('nudge').textContent = '';
  $('hint').hidden = true;
  $('hook-box').hidden = true;
  $('form').hidden = false;
  $('answer').value = '';
  $('answer').placeholder = S.mode === 'capital' ? 'Type the capital' : S.deck === 'us' ? 'Type the state' : 'Type the territory';
  $('answer').setAttribute('aria-label', $('answer').placeholder);
  $('submit').textContent = 'Check';
  $('btn-hint').hidden = $('btn-give').hidden = false;
  $('btn-hook').hidden = true;
  document.querySelector('.ask').hidden = false;

  $('prompt').textContent = S.mode === 'capital' && S.showName ? `What is the capital of ${e.name}?` : MODES[S.mode].prompt();
  const flagMode = S.mode === 'flag';
  layout();
  $('stage').hidden = !flagMode;
  $('btn-flag').hidden = flagMode;
  if (flagMode) {
    $('stage-flag').src = flagURL(e, { quiz: true });
    $('stage-note').textContent = e.twin ? `Near-identical twin exists: this one is in ${GROUPS.world[e.groups[0]]}` : '';
    atlas.clear();
    atlas.overview();
  } else {
    showAskFlag();
    layout();
    atlas.show(e, { star: S.mode === 'capital' && S.showStar, pulse: true });
    if (S.fly) atlas.context(e);
  }
  const n = session.done;
  $('fill').style.width = `${n / session.total * 100}%`;
  $('count').textContent = `${n} / ${session.total}`;
  const sc = session.score();
  $('score').textContent = session.streak > 2 ? `${session.streak} in a row` : sc.asked ? `${sc.pct}%` : '';
  layout();
  $('answer').focus({ preventScroll: true });
}

function showAskFlag() {
  const img = $('dock-flag');
  img.hidden = !q.flagOn;
  if (q.flagOn) { img.src = flagURL(q.e, { quiz: S.mode === 'name' }); img.alt = 'Flag of this territory'; }
  $('btn-flag').textContent = q.flagOn ? 'Hide flag' : 'Show flag';
}

function giveHint() {
  if (q.state !== 'ask') return;
  q.hints++;
  const hook = store.hook(S.deck, q.e.id);
  const lv = hook ? q.hints - 1 : q.hints;
  $('hint').hidden = false;
  $('hint').textContent = lv < 1 ? `“${hook}”` : hint(answerText(q.e), lv);
  $('answer').focus({ preventScroll: true });
  layout();
}

function nudge(text) {
  $('nudge').textContent = text;
  const d = $('dock'); d.classList.remove('shake'); void d.offsetWidth; d.classList.add('shake');
  $('answer').select();
}

function submit() {
  const text = $('answer').value;
  if (q.state === 'right') return ask();
  if (q.state === 'wrong') {
    if (!S.retype) return ask();
    const r = judge.check(text, q.e, field());
    if (r.verdict === 'right' || r.verdict === 'typo') return ask();
    return nudge(text.trim() ? 'Not quite. Copy it from above.' : 'Type it once to lock it in.');
  }
  const r = judge.check(text, q.e, field(), { strict: S.strict });
  if (r.verdict === 'empty') return;
  if (r.verdict === 'ambiguous') return nudge('More than one place fits that. Which one exactly?');
  if (r.verdict === 'other-field' && !q.nudged) { q.nudged = true; return nudge(field() === 'capital' ? 'That is the territory. Type its capital.' : 'That is its capital. Type the territory.'); }
  if (r.verdict === 'close' && !q.nudged) { q.nudged = true; return nudge('Very close. Check the spelling.'); }
  resolve(r.verdict === 'right' || r.verdict === 'typo', r);
}

function resolve(ok, r = {}) {
  const e = q.e, guess = r.guess && r.guess !== e.id ? byId(r.guess) : null;
  q.state = ok ? 'right' : 'wrong';
  const hinted = q.hints > 0;
  session.answer({ ok, hinted, ms: performance.now() - q.t0, guess: ok ? null : guess?.id ?? null });
  $('dock').dataset.state = q.state;
  $('nudge').textContent = '';
  $('stage').hidden = true;
  document.querySelector('.ask').hidden = true;
  $('btn-hint').hidden = $('btn-give').hidden = $('btn-flag').hidden = true;
  $('verdict').replaceChildren(...verdict(e, ok, hinted, r.verdict === 'typo', guess));

  // reveal on the map: answer, wrong guess and neighbours, all named
  const cap = S.mode === 'capital';
  const same = cap && e.capital === e.name;
  const labels = [{ e, text: e.name, kind: 'target', rank: 1 }];
  if (cap && e.cap && !same) labels.push({ e, text: e.capital, kind: 'target', rank: 0, at: e.cap });
  if (guess) labels.push({ e: guess, text: cap ? `${guess.name} (${guess.capital})` : guess.name, kind: 'guess', rank: 2 });
  for (const id of e.nb || []) { const n = byId(id); if (n && n !== guess) labels.push({ e: n, text: n.name, kind: 'near', rank: 5 }); }
  atlas.show(e, { guess, star: S.mode === 'capital', labels });
  atlas.tintOne(e.id, css(ok ? (hinted ? '--hinted' : '--m2') : '--m1'));

  const first = session.results.get(e.id);
  if (!ok) offerHook(e);
  layout();
  if (ok) {
    $('answer').value = '';
    $('answer').placeholder = 'Enter for the next one';
    $('submit').textContent = 'Next';
    if (S.mode === 'flag') atlas.context(e);
    if (S.autoNext) timer = setTimeout(ask, S.mode === 'flag' || r.verdict === 'typo' || first !== 'clean' ? 2600 : 1500);
  } else {
    $('answer').value = '';
    $('answer').placeholder = S.retype ? `Type “${answerText(e)}” to go on` : 'Enter for the next one';
    $('submit').textContent = 'Next';
    if (guess) atlas.both(e, guess); else atlas.context(e);
  }
  $('answer').focus({ preventScroll: true });
}

function verdict(e, ok, hinted, typo, guess) {
  const tag = ok ? (hinted ? ['hinted', '✓ Right, with a hint'] : ['right', typo ? '✓ Right, watch the spelling' : '✓ Right']) : ['wrong', guess ? '✗ That was a different one' : '✗ The answer is'];
  const meta = [S.mode === 'capital' ? `Capital of <b>${e.name}</b>` : e.capital && e.capital !== e.name ? `Capital <b>${e.capital}</b>` : '', GROUPS[S.deck][e.groups[0]], e.sov ? byId(e.sov)?.name : ''].filter(Boolean).join(' · ');
  const out = [row(e, `<span class="v-tag ${tag[0]}">${tag[1]}</span><div class="v-name">${answerText(e)}</div><div class="v-meta">${meta}${e.flagOf ? ' · flies its sovereign’s flag' : ''}</div>`)];
  if (guess) out.push(row(guess, `<div class="v-meta">You wrote</div><div class="v-name">${answerText(guess)}</div><div class="v-meta">${S.mode === 'capital' ? guess.name + ' · ' : ''}${GROUPS[S.deck][guess.groups[0]]}</div>`, true));
  if (S.mode === 'capital' && e.note) out.push(el('p', { className: 'v-note', textContent: e.note }));
  const hook = store.hook(S.deck, e.id);
  if (hook && !ok) out.push(el('p', { className: 'v-note hook', textContent: `Your hook: “${hook}”` }));
  return out;
}
const row = (e, html, small) => { const d = el('div', { className: 'v-row' + (small ? ' small' : '') }, el('img', { src: flagURL(e), alt: `Flag of ${e.name}` }), el('div', { innerHTML: html })); return d; };

function offerHook(e) {
  const b = $('btn-hook');
  b.hidden = false;
  b.textContent = store.hook(S.deck, e.id) ? 'Edit memory hook' : 'Add memory hook';
  b.onclick = () => { $('hook-box').hidden = false; $('hook').value = store.hook(S.deck, e.id); layout(); $('hook').focus(); };
  $('hook').oninput = () => store.setHook(S.deck, e.id, $('hook').value);
}

// ---------- results ----------
function finish() {
  const r = session.score(), test = session.type === 'test';
  if (!r.asked) return goHome();
  const misses = [...session.results].filter(([, v]) => v !== 'clean').map(([id]) => id);
  const complete = !session.current;
  let best = '';
  if (test && complete && !session.custom) {
    const k = `${S.deck}.${S.mode}.${[...session.results.keys()].sort().join()}`.split('').reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) | 0, 7).toString(36);
    const old = store.best[k];
    if (!old || r.pct > old.pct || (r.pct === old.pct && r.ms < old.ms)) { store.best[k] = { pct: r.pct, ms: r.ms }; best = old ? `New best for this set. Before: ${old.pct}% in ${mmss(old.ms)}.` : ''; } else best = `Best for this set: ${old.pct}% in ${mmss(old.ms)}.`;
    store.save();
  }
  setView('results');
  $('r-title').textContent = !complete ? 'Stopped early' : test ? `${r.pct}%` : misses.length ? 'Session done' : 'Clean sweep';
  $('r-sub').textContent = [`${MODES[S.mode].title()}, ${plural(r.asked, 'place')} in ${mmss(r.ms)}.`, best, !test && complete ? 'What you missed is due again tomorrow.' : ''].filter(Boolean).join(' ');
  if (!misses.length && !test) $('r-sub').textContent = `${MODES[S.mode].title()}, ${plural(r.asked, 'place')} in ${mmss(r.ms)}. All recalled first time.`;
  $('r-tally').innerHTML = [['right', '✓ First try', r.clean], ['hinted', '✓ With a hint', r.hinted], ['wrong', '✗ Missed', r.missed]].map(([c, l, n]) => `<div><b>${n}</b><span class="v-tag ${c}">${l}</span></div>`).join('');
  $('r-misses').replaceChildren(...(misses.length ? [el('h3', { textContent: 'Look at these again' })] : []), ...misses.map((id) => {
    const e = byId(id), g = session.guesses.get(id) && byId(session.guesses.get(id));
    const b = el('button', { className: 'miss', type: 'button' }, el('img', { src: flagURL(e), alt: '' }), el('div', {}, el('b', { textContent: answerText(e) }), el('small', { textContent: [S.mode === 'capital' ? e.name : e.capital, g ? `you wrote ${answerText(g)}` : ''].filter(Boolean).join(' · ') })));
    b.onclick = () => { atlas.show(e, { guess: g, star: S.mode === 'capital', labels: [{ e, text: e.name, kind: 'target', rank: 0 }, ...(g ? [{ e: g, text: g.name, kind: 'guess', rank: 1 }] : [])] }); if (g) atlas.both(e, g); else atlas.context(e); };
    return b;
  }));
  $('r-drill').hidden = !misses.length;
  $('r-again').className = misses.length ? 'btn quiet' : 'btn primary';
  $('r-drill').onclick = () => start(misses, 'weak');
  $('r-again').onclick = () => { const ids = plan(pool(), S.session, { store, deck: S.deck, mode: S.mode, newPer: S.newPer }).ids; if (ids.length) start(); else goHome(); };
  const c = new Map([...session.results].map(([id, v]) => [id, css(v === 'clean' ? '--right' : v === 'hint' ? '--hinted' : '--wrong')]));
  atlas.clear();
  atlas.tint(c);
  atlas.overview(false, [...session.results.keys()].map((i) => byId(i)));
}

function goHome() {
  setView('home');
  atlas.clear();
  renderHome();
  atlas.overview(false, pool());
}

// ---------- explore ----------
function explore() {
  setView('explore');
  $('card').hidden = true;
  exploreSel = null;
  atlas.clear();
  paintMastery(filtered());
  $('x-list').replaceChildren(...deckEntries().flatMap((e) => [new Option(e.name), ...(e.capital && e.capital !== e.name ? [new Option(e.capital)] : [])]));
  exploreLabels();
  atlas.overview();
}
function exploreLabels() {
  $('x-labels').textContent = labelsOn ? 'Names on' : 'Names off';
  $('x-labels').setAttribute('aria-pressed', labelsOn);
  const l = labelsOn ? deckEntries().filter((e) => e.status !== 'E' && e !== exploreSel).map((e) => ({ e, text: e.name, rank: 20 - Math.log(e.km2 + 1) })) : [];
  if (exploreSel) l.push({ e: exploreSel, text: exploreSel.name, kind: 'target', rank: -99 });
  atlas.setLabels(l);
}
function pickExplore(e, fly = false) {
  exploreSel = e;
  const card = $('card');
  card.hidden = !e;
  if (!e) { atlas.clear(); exploreLabels(); return; }
  atlas.show(e, { star: true });
  exploreLabels();
  if (fly) atlas.context(e);
  const facts = [['Capital', e.capital || 'None'], [S.deck === 'us' ? 'Region' : 'Continent', e.groups.map((g) => GROUPS[S.deck][g]).join(', ')],
    ...(S.deck === 'us' ? [] : [['Status', STATUS_ONE[e.status]], ...(e.sov ? [['Belongs to', byId(e.sov)?.name]] : [])]), ['Area', `${e.km2.toLocaleString('en')} km²`],
    ...Object.entries({ name: 'Map', flag: 'Flag', capital: 'Capital recall' }).filter(([m]) => askable(e, m)).map(([m, l]) => [m === 'capital' ? l : `${l} recall`, ['New', 'Learning', 'Familiar', 'Mastered'][level(rec(e, m))]])];
  const wrongs = Object.entries(['name', 'flag', 'capital'].reduce((a, m) => { for (const [k, n] of Object.entries(rec(e, m)?.w || {})) a[k] = (a[k] || 0) + n; return a; }, {})).sort((a, b) => b[1] - a[1]).map(([k]) => byId(k)).filter(Boolean).slice(0, 4);
  const links = (title, list) => (list.length ? [el('label', { textContent: title }), el('div', { className: 'chips' }, ...list.map((n) => el('button', { type: 'button', textContent: n.name, onclick: () => pickExplore(n, true) })))] : []);
  const hook = el('input', { type: 'text', id: 'x-hook', maxLength: 140, value: store.hook(S.deck, e.id), placeholder: 'A picture, rhyme or story' });
  hook.oninput = () => store.setHook(S.deck, e.id, hook.value);
  card.replaceChildren(
    el('img', { src: flagURL(e), alt: `Flag of ${e.name}` }), el('h2', { textContent: e.name }),
    el('dl', {}, ...facts.flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', { textContent: v })])),
    ...(e.note ? [el('p', { className: 'v-note', textContent: e.note })] : []),
    ...links('Land neighbours', (e.nb || []).map((i) => byId(i)).filter(Boolean)), ...links('You have mixed it up with', wrongs),
    el('label', { htmlFor: 'x-hook', textContent: 'Your memory hook' }), hook,
  );
  card.scrollTop = 0;
}

// ---------- wiring ----------
function wire() {
  $('preset').onchange = (ev) => { if (ev.target.value) { S.status = [...ev.target.value]; store.save(); renderHome(); } };
  $('shape').onchange = (ev) => { store.set('shape', ev.target.value); renderHome(); };
  $('edit-list').onclick = openList;
  $('l-done').onclick = () => $('list-dialog').close();
  $('list-dialog').addEventListener('close', renderHome);
  $('start').onclick = () => start();
  $('explore').onclick = explore;
  $('quit').onclick = finish;
  $('r-home').onclick = goHome;
  $('x-home').onclick = goHome;
  $('x-labels').onclick = () => { labelsOn = !labelsOn; exploreLabels(); };
  $('x-search').oninput = () => {
    const t = $('x-search').value.trim().toLowerCase();
    const e = t && deckEntries().find((x) => [x.name, x.capital].some((n) => n?.toLowerCase() === t));
    if (e) { pickExplore(e, true); }
  };
  $('x-search').onkeydown = (ev) => {
    if (ev.key !== 'Enter') return;
    const t = $('x-search').value.trim().toLowerCase();
    const e = t && deckEntries().find((x) => [x.name, x.capital, ...(x.alt || [])].some((n) => n?.toLowerCase().startsWith(t)));
    if (e) pickExplore(e, true);
  };

  $('form').onsubmit = (ev) => { ev.preventDefault(); submit(); };
  $('btn-hint').onclick = giveHint;
  $('btn-give').onclick = () => { if (q.state === 'ask') resolve(false); };
  $('btn-flag').onclick = () => { q.flagOn = !q.flagOn; showAskFlag(); layout(); $('answer').focus({ preventScroll: true }); };
  $('answer').onkeydown = (ev) => {
    if (ev.key === '/') { ev.preventDefault(); giveHint(); }
    else if (ev.key === 'Enter' && ev.ctrlKey) { ev.preventDefault(); if (q.state === 'ask') resolve(false); }
    else if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') { ev.preventDefault(); atlas.zoomBy(ev.key === 'ArrowUp' ? 0.8 : -0.8); }
  };
  $('answer').oninput = () => { $('nudge').textContent = ''; if (q?.state === 'right') clearTimeout(timer); };
  $('hook').onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); $('hook-box').hidden = true; $('answer').focus(); } };

  $('z-in').onclick = () => atlas.zoomBy(1);
  $('z-out').onclick = () => atlas.zoomBy(-1);
  const target = () => (view === 'play' && !(S.mode === 'flag' && q.state === 'ask') ? q.e : view === 'explore' ? exploreSel : null);
  $('z-close').onclick = () => { const e = target(); if (e) atlas.closeUp(e); };
  $('z-back').onclick = () => { const e = target(); if (e) atlas.context(e); else atlas.overview(); };

  $('export').onclick = () => {
    const a = el('a', { href: URL.createObjectURL(new Blob([JSON.stringify(store.dump())], { type: 'application/json' })), download: `know-the-globe-${new Date().toISOString().slice(0, 10)}.json` });
    a.click();
  };
  $('import').onclick = () => $('import-file').click();
  $('import-file').onchange = async (ev) => {
    try {
      const d = JSON.parse(await ev.target.files[0].text());
      if (!d.records || !d.settings) throw 0;
      if (!confirm('Replace the progress on this device with the backup?')) return;
      store.load(d); store.save(); location.reload();
    } catch { alert('That file is not a Know the Globe backup.'); }
    ev.target.value = '';
  };
  $('reset').onclick = () => { if (confirm('Erase all recall progress and best scores on this device? Memory hooks and settings stay. This cannot be undone.')) { store.resetProgress(); renderHome(); } };

  addEventListener('resize', () => { atlas.resize(); layout(); });
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { if (S.theme === 'auto') { atlas.retheme(); if (view === 'home') renderHome(); } });
  // Closing or reloading mid-session loses only the queue; every answer is already saved.
}

async function boot() {
  const json = async (f) => { const r = await fetch(`data/${f}`); if (!r.ok) throw new Error(`${f}: ${r.status}`); return r.json(); };
  const [world, us, extra, meta, fw, fu] = await Promise.all(['map-world.json', 'map-us.json', 'map-extra.json', 'entries.json', 'flags-world.json', 'flags-us.json'].map(json));
  flags.world = fw; flags.us = fu;
  data = { world, us, lakes: extra.lakes, land110: { type: 'MultiPolygon', coordinates: extra.land110.map((r) => [r.slice().reverse()]) }, // d3 wants the opposite winding
    halos: meta.halos, entries: { world: meta.world, us: meta.us } };
  data.index = { world: new Map(meta.world.map((e) => [e.id, e])), us: new Map(meta.us.map((e) => [e.id, e])) };
  await document.fonts.load('16px "Map Label"').catch(() => {});
  atlas = new Atlas($('map'), data);
  await atlas.ready;
  atlas.setLocator($('locator'));
  useDeck();
  wire();
  renderOptions();
  setView('home');
  renderHome();
  atlas.overview(true, pool());
  atlas.warmLabels([...data.entries.world, ...data.entries.us]);
}

boot().catch((err) => {
  console.error(err);
  $('loading').firstElementChild.textContent = location.protocol === 'file:'
    ? 'Open this through a web server (see README): browsers block map data for local files.'
    : `The map could not load (${err.message}). Reload to try again; WebGL must be enabled.`;
});
