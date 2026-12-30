import assert from 'node:assert/strict';
import {
  SPAN, cloneKnowledge, freshKnowledge, intersectKnowledge, keyOf, newTie, orderEvidenceSpeeds,
  orderSpeeds, projectFocusOrders, syncKnowledge, tieWords,
} from '../inference/knowledge.mjs';

// Compare with the full intersection, including a cut which removes
// the only Speed with a budget witness or with a live key on a tie.
export default () => {
  const costly = keyOf(32, 32, 0), absent = keyOf(1, 0, 0);
  const table = Array.from({ length: SPAN }, (_, i) => i);
  const fast = { fast: 'a', slow: 'b', tf: table, ts: table };
  const reverse = { ...fast, fast: 'b', slow: 'a' };
  const self = { ...fast, slow: 'a', ts: table.map(() => 8), strict: true };
  for (const spent of [false, true]) {
    const kn = freshKnowledge(null, false, spent);
    kn.natures = new Map();
    for (const [name, k] of [['Bold', 0], ['Serious', costly], ['Quiet', absent]]) {
      const sub = freshKnowledge(null, false, spent);
      sub.keys.fill(0);
      sub.keys[k] = 1;
      sub.nature = name;
      kn.natures.set(name, sub);
    }
    syncKnowledge(kn);
    const original = cloneKnowledge(new Map([['a', kn]])).get('a');
    const tie = newTie();
    tie.set(tieWords([0, 8, 32]), 0);
    tie.set(tieWords([0, 1, 2, 32]), costly * 2);
    const keys = [0, costly];
    // Narrow a partner through a third holder, then revisit the first
    // order. A tie or an exhausted point budget can empty a nature.
    const partner = cloneKnowledge([['b', kn]]).get('b');
    intersectKnowledge(partner, keys, partner.dom, { spe: tie });
    const known = freshKnowledge({ evs: { spe: 8 } }, true);
    const base = new Map([['a', kn], ['b', partner], ['c', known]]);
    const bound = { ...fast, fast: 'b', slow: 'c', tfByNature: { Bold: table.map(v => v + 1) } };
    for (const rules of [[], [fast, bound], [fast, bound, reverse], [fast, bound, self, { ...reverse, strict: true }]]) {
      const full = cloneKnowledge(base);
      const moved = orderSpeeds(full, rules);
      for (const id of base.keys()) {
        const partial = cloneKnowledge(base);
        assert.equal(projectFocusOrders(partial, rules, id), moved);
        for (const [other, result] of partial) {
          assert.deepEqual(result, (id === other ? full : base).get(other));
        }
      }
    }
    for (const chain of [null, new Map(keys.map(k => [k, true])), { size: 2, toKeys: () => Int32Array.from(keys) }]) {
      for (const rules of [[], [fast], [self], [fast, reverse], [fast, { ...reverse, strict: true }]]) {
        const observer = freshKnowledge({ evs: { spe: 8 } }, true);
        const flat = structuredClone(kn.dom);
        flat.spe[1] = 0;
        const rec = { id: 'a', kn, chain, knKeys: keys, flat, ties: { spe: tie } };
        const other = { id: 'b', kn: observer, flat: structuredClone(observer.dom) };
        const full = cloneKnowledge(new Map([['a', kn], ['b', observer]]));
        intersectKnowledge(full.get('a'), keys, flat, rec.ties);
        orderSpeeds(full, rules);
        orderEvidenceSpeeds([rec, other], rules);
        for (const r of [rec, other]) assert.deepEqual(r.flat.spe, full.get(r.id).dom.spe);
        assert.deepEqual(kn, original);
      }
    }
  }
};
