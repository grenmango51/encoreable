import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs } from '../inference/evs.mjs';

export default async ({ played, readOff }) => {
  const quiet = { nature: 'Quiet', ivs: { spe: 0 }, evs: { hp: 4 } };
  const chain = (item, first, second) => played('gen9ou', [
    [{ species: 'Jolteon', ability: 'Volt Absorb', moves: ['Calm Mind', 'Wish'], ...first },
      { species: 'Electrode', ability: 'Soundproof', item, moves: ['Charge'], ...quiet }],
    [{ species: 'Espeon', ability: 'Magic Bounce', moves: ['Calm Mind'], ...second }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1'], ['switch 2', 'move 1'], ['move 1', 'move 1']], 0);
  const read = async game => {
    const sets = readOff(game);
    sets[1][0].ability = 'Magic Bounce';
    const result = await inferSpreads({ ...game, sets, known: [false, false] });
    assert(result.complete);
    assert.deepEqual(result.warnings, []);
    for (const [s, team] of game.sets.entries()) for (const [i, set] of team.entries()) {
      const id = `p${s + 1}:${i}`;
      assert(acceptsEVs(result.knowledge.get(id), set.evs, set.nature, set.ivs || {}));
      assert(result.equipment.get(id).items.includes(set.item || ''));
    }
    return result;
  };
  // Espeon must explain both going after Jolteon and going before
  // Electrode. The second order rules out an item that would let
  // even a slow Jolteon act first in the first two turns.
  const tight = await read(chain('Air Balloon', { nature: 'Timid', evs: { hp: 4, spe: 252 } }, { evs: { spe: 252 } }));
  assert(!acceptsEVs(tight.knowledge.get('p1:0'), quiet.evs, quiet.nature, quiet.ivs));
  assert(!tight.equipment.get('p1:0').items.includes('Iron Ball'));

  // With the third item hidden the same order admits that slow lead.
  await read(chain('Lagging Tail', quiet, quiet));
};
