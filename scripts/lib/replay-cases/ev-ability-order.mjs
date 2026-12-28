import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  const play = (ability, spe) => played('gen9ou', [
    [{ species: 'Electrode', ability: 'Static', moves: ['Rain Dance', 'Charge'], evs: { spe: 252 }, nature: 'Timid' }],
    [{ species: 'Floatzel', ability, moves: ['Bulk Up'], evs: { hp: 4, spe },
      ivs: { spe: spe ? 31 : 0 }, nature: spe ? 'Serious' : 'Quiet' }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']], 1);
  // One order needs the ability. The other can come from either
  // ability, including an unusually slow spread with the same one.
  const fast = play('Swift Swim', 252), slow = play('Water Veil', 4), also = play('Swift Swim', 0);
  assert(!verifiedReplay(fast.observed, slow.observed).match);
  assert(verifiedReplay(slow.observed, also.observed).match);
  for (const game of [fast, slow]) {
    const hidden = game.sets[1].map(s => ({ ...s, boxes: { ability: 'assumed' } }));
    const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
    assert(r.complete && !r.warnings.length);
    const target = r.pokemon.find(p => p.id === 'p2:0');
    const { abilities } = r.equipment.get(target.id);
    for (const candidate of game === fast ? [fast] : [slow, also]) {
      const [set] = candidate.sets[1];
      assert(abilities.includes(set.ability));
      assert(target.contains(set.evs, set.nature, set.ivs || {}));
    }
    if (game === fast) assert.deepEqual(abilities, ['Swift Swim']);
  }
};
