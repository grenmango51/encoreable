import assert from '../soft-assert.mjs';
import { createRequire } from 'node:module';
import { readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

// Each hit of a Beat Up goes by the base Attack of a party member over the base Defense of the target. No spread of either
// changes it, so the solver may not take it for a hit by the stats that Showdown reads first.
export default async ({ played }) => {
  const game = played('gen3ou', [
    [{ species: 'Dugtrio', ability: 'Arena Trap', moves: ['Beat Up', 'Earthquake'] }, { species: 'Metagross', ability: 'Clear Body', moves: ['Protect'] }],
    [{ species: 'Dusclops', ability: 'Pressure', moves: ['Calm Mind'] }],
  ], ['move 1', 'move 1'], [['move 2', 'move 1']], 0);
  const turns = splitTurns(battleLines(game.observed)), slots = game.sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: `p${s + 1}`, name })));
  const built = await reconstruct({ ...game, packedTeams: game.sets.map(team => Teams.pack(team)) });
  assert(built.report.complete);
  const { hits } = await readHits({ built }, slots, turns, 0, { turn: 2, index: turns[2].length, expected: '', actual: '' });
  const called = hits.filter(hit => hit.turn === 1), own = hits.find(hit => hit.turn === 2);
  assert.equal(called.length, 2);
  assert.deepEqual(called.map(({ raises, against }) => [raises.slot, raises.value, against.slot, against.value]), [[undefined, 80, undefined, 130], [undefined, 135, undefined, 130]]);
  // Dugtrio's own 80 deals 5 to 7, and Metagross's 135 deals 8 to 10.
  assert.deepEqual(called.map(({ exact, raises, against }) => exact.amounts(1, [raises.value, against.value])).map(all => [all.at(-1), all[0]]), [[5, 7], [8, 10]]);
  assert.deepEqual([own.raises.slot, own.against.slot].map(slot => slot.name), ['Dugtrio', 'Dusclops']);
};
