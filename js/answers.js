// Answer checking: forgiving about accents, "St", "the", "Islands" and small typos,
// but never lets one territory's name pass for another's (Niger is not a typo of Nigeria).

const SPECIAL = { ø: 'o', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ı: 'i', æ: 'ae', œ: 'oe', ß: 'ss', ə: 'e' };

export function normalize(s) {
  return s
    .toLowerCase()
    .replace(/[øłđðþıæœßə]/g, (c) => SPECIAL[c])
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/['’‘ʻʼ`´.]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\b(st|ste|sainte)\b/g, 'saint')
    .replace(/^the /, '')
    .replace(/ the$/, '');
}

const squash = (s) => s.replace(/ /g, '');

function variants(text) {
  const n = normalize(text);
  const out = new Set([squash(n)]);
  const short = n.replace(/ (islands?|atoll|reef)$/, '');
  if (short.length > 3) out.add(squash(short));
  // "Trinidad & Tobago" and "Trinidad Tobago" both work
  out.add(squash(n.replace(/ and /g, ' ')));
  return out;
}

// Words that fit several territories: ask again instead of marking wrong.
const AMBIGUOUS = { congo: ['COD', 'COG'], korea: ['PRK', 'KOR'], virginislands: ['VGB', 'VIR'], carolina: ['NC', 'SC'], dakota: ['ND', 'SD'] };

export function distance(a, b, max = 4) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let p2 = null;
  let p = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(p[j] + 1, row[j - 1] + 1, p[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], p2[j - 2] + 1);
    }
    p2 = p; p = row;
  }
  return p[b.length];
}

const allowance = (len) => (len <= 4 ? 0 : len <= 7 ? 1 : len <= 12 ? 2 : 3);

export class Judge {
  constructor(entries) {
    this.keys = { name: new Map(), capital: new Map() }; // squashed text -> Set of ids
    this.own = { name: new Map(), capital: new Map() }; // id -> Set of squashed texts
    this.extras = new Set(entries.filter((e) => e.status === 'E').map((e) => e.id));
    for (const e of entries) {
      const name = [e.name, ...(e.alt || [])];
      const cap = e.capital ? [e.capital, ...(e.capAlt || [])] : [];
      for (const [field, list] of [['name', name], ['capital', cap]]) {
        const own = new Set(list.flatMap((t) => [...variants(t)]));
        this.own[field].set(e.id, own);
        for (const k of own) {
          if (!this.keys[field].has(k)) this.keys[field].set(k, new Set());
          this.keys[field].get(k).add(e.id);
        }
      }
    }
  }

  /**
   * @returns {{verdict:'right'|'typo'|'wrong'|'close'|'ambiguous'|'other-field'|'empty', guess?:string}}
   *   guess = id of the territory the player actually named, when it was a different one.
   */
  check(input, entry, field, { strict = false } = {}) {
    const g = squash(normalize(input));
    if (!g) return { verdict: 'empty' };
    const own = this.own[field].get(entry.id);
    if (own.has(g)) return { verdict: 'right' };

    if (field === 'name' && AMBIGUOUS[g]?.includes(entry.id)) return { verdict: 'ambiguous' };

    const exact = this.keys[field].get(g);
    const otherField = field === 'name' ? 'capital' : 'name';
    if (!exact && this.own[otherField].get(entry.id).has(g)) return { verdict: 'other-field' };
    if (exact) return { verdict: 'wrong', guess: [...exact][0] };

    let mine = 99, best = 99, bestId = null;
    for (const [k, ids] of this.keys[field]) {
      let d = distance(g, k);
      if (own.has(k)) { if (d <= allowance(k.length)) mine = Math.min(mine, d); continue; }
      if ([...ids].every((i) => this.extras.has(i))) continue; // optional extras never block a typo
      if (d && k.startsWith(g)) d -= 0.5; // half-typed beats misspelt
      if (d <= allowance(k.length) && d < best) { best = d; bestId = [...ids][0]; }
    }
    if (mine < 99) {
      if (mine < best && !strict) return { verdict: 'typo' };
      if (mine <= best) return { verdict: 'close' };
    }
    return bestId ? { verdict: 'wrong', guess: bestId } : { verdict: 'wrong' };
  }
}

/** Letter-pattern hint. level 1 = first letters, each further level reveals one more per word. */
export function hint(text, level) {
  return text.split(' ').map((w) => {
    if (/^(and|the|of|da|la)$/i.test(w)) return w;
    let shown = 0;
    const cap = Math.max(1, Math.ceil(w.replace(/[^\p{L}]/gu, '').length * 0.6));
    return [...w].map((ch) => (!/\p{L}/u.test(ch) ? ch : shown++ < Math.min(level, cap) ? ch : '_')).join('');
  }).join('  ');
}
