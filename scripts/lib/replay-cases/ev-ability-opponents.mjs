import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  const play = (ability, spe) => played('gen9ou', [
    [{ species: 'Salamence', ability: 'Moxie', moves: ['Dragon Dance'], nature: 'Jolly', evs: { hp: 4, spe: 252 } }],
    [{ species: 'Floatzel', ability, moves: ['Rain Dance', 'Bulk Up'], nature: spe ? 'Serious' : 'Quiet',
      evs: { hp: 4, spe }, ivs: { spe: spe ? 31 : 0 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2']], 0);
  // Neither Speed is known. Each order separately could use either
  // ability. The reversal needs one ability to beat the same opponent.
  const reversal = play('Swift Swim', 124), steady = play('Water Veil', 124), slow = play('Swift Swim', 0);
  assert(!verifiedReplay(reversal.observed, steady.observed).match);
  assert(verifiedReplay(steady.observed, slow.observed).match);
  for (const game of [reversal, steady]) {
    const hidden = game.sets[1].map(s => ({ ...s, boxes: { ability: 'assumed' } }));
    const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [false, false] });
    assert(r.complete && !r.warnings.length);
    const abilities = r.equipment.get('p2:0').abilities;
    for (const { sets } of game === reversal ? [game] : [game, slow]) {
      assert(abilities.includes(sets[1][0].ability));
      for (const [s, [set]] of sets.entries()) {
        const target = r.pokemon.find(p => p.id === `p${s + 1}:0`);
        assert(target.contains(set.evs, set.nature, set.ivs || {}));
      }
    }
    if (game === reversal) assert.deepEqual(abilities, ['Swift Swim']);
  }
};
