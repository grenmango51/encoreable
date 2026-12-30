import assert from 'node:assert/strict';
import {
  BUDGET, FLAT, KEYS, KEY_SUM, SPAN, aliveOf, freshKnowledge, keyOf, maskKeys, newTie, pairName,
  syncKnowledge, tieWords, tighten,
} from '../inference/knowledge.mjs';

// The same two masks can occur at opposite ends of the budget. A
// supported input on the cheaper key need not fit the more expensive one.
export default () => {
  const keys = [keyOf(32, 32, 2), keyOf(0, 0, 0), keyOf(1, 21, 12), keyOf(32, 32, 3), keyOf(0, 0, 2)];
  const values = [0, 1, 2, 30, 31, 32];
  const pairs = [[0, 1], [0, 2], [1, 2]];
  const mask = () => Uint8Array.from({ length: SPAN }, (_, v) => Number(values.includes(v)));
  for (const spent of [false, true]) for (let flags = 1; flags < 64; flags++) {
    const ties = {};
    const allowed = (j, k, v) => !(flags & (1 << j)) || (KEY_SUM[k] % 2 ? v <= j : v >= 30 - j);
    const paired = (q, u, v) => !(flags & (8 << q)) || (u + v + q) % 3 !== 0;
    for (const [j, s] of FLAT.entries()) {
      if (!(flags & (1 << j))) continue;
      const t = ties[s] = newTie();
      for (const k of keys) t.set(tieWords(values.filter(v => allowed(j, k, v))), 2 * k);
    }
    for (const [q, [i, j]] of pairs.entries()) {
      if (!(flags & (8 << q))) continue;
      const t = ties[pairName(FLAT[i], FLAT[j])] = new Uint8Array(SPAN * SPAN);
      for (const u of values) for (const v of values) t[u * SPAN + v] = +paired(q, u, v);
    }
    const kn = { keys: new Uint8Array(KEYS), dom: Object.fromEntries(FLAT.map(s => [s, mask()])), ties, spent };
    const seen = new Set(), flat = FLAT.map(() => new Set());
    for (const k of keys) {
      kn.keys[k] = 1;
      for (const a of values) for (const b of values) for (const c of values) {
        const cost = KEY_SUM[k] + a + b + c;
        if (spent ? cost !== BUDGET : cost > BUDGET) continue;
        const row = [a, b, c];
        if (!row.every((v, j) => allowed(j, k, v)) || !pairs.every(([i, j], q) => paired(q, row[i], row[j]))) continue;
        seen.add(k);
        row.forEach((v, j) => flat[j].add(v));
      }
    }
    tighten(kn);
    assert.deepEqual(new Set(maskKeys(kn.keys)), seen);
    for (const [j, s] of FLAT.entries()) assert.deepEqual(new Set(aliveOf(kn.dom[s])), flat[j]);
  }

  // The first nature has dead entries in both tables. Later natures
  // allow those values, but on a different key and beside another Speed.
  const summary = freshKnowledge({}, false);
  const pair = pairName('atk', 'spe');
  summary.natures = new Map();
  for (const [k, atk, spe] of [[0, 31, 1], [1, 0, 2], [2, 32, 3]]) {
    const sub = freshKnowledge({}, false);
    sub.keys.fill(0);
    sub.keys[k] = 1;
    sub.dom.atk.fill(0);
    sub.dom.atk[atk] = 1;
    sub.dom.spe.fill(0);
    sub.dom.spe[spe] = 1;
    sub.ties.atk = newTie();
    sub.ties.atk.set(tieWords([0, 31, 32]), 2 * k);
    sub.ties[pair] = new Uint8Array(SPAN * SPAN).fill(1);
    summary.natures.set(k, sub);
  }
  syncKnowledge(summary);
  for (const [k, sub] of summary.natures) {
    const atk = sub.dom.atk.indexOf(1), spe = sub.dom.spe.indexOf(1);
    assert.deepEqual([...summary.ties.atk.slice(2 * k, 2 * k + 2)], [...tieWords([atk])]);
    assert.equal(summary.ties[pair][atk * SPAN + spe], 1);
    assert.equal(sub.ties[pair][0], 1);
    assert.deepEqual([...sub.ties.atk.slice(2 * k, 2 * k + 2)], [...tieWords([0, 31, 32])]);
  }
  assert.equal(summary.ties[pair].reduce((a, b) => a + b), 3);
};
