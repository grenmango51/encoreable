import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fitHits, readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';
import { trainingFor } from '../replay-teams.mjs';

const { Battle, Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // The same maximum on Dusclops has to work with both opponents.
  // The one switching in can need a lower IV to match the first pair.
  const game = played('gen9ou@@@hpsharefirstmod', [
    [{ species: 'Dusclops', ability: 'Frisk', item: 'Eviolite', moves: ['Pain Split'],
      nature: 'Calm', evs: { hp: 252, spd: 252 } }],
    [{ species: 'Iron Moth', ability: 'Quark Drive', item: 'Booster Energy', moves: ['Fiery Dance', 'Sludge Wave'],
      nature: 'Modest', evs: { spa: 168 } },
    { species: 'Garchomp', ability: 'Rough Skin', item: 'Leftovers', nature: 'Jolly', ivs: { hp: 0 },
      evs: { atk: 252 }, moves: ['Earthquake'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 1', 'move 2'], ['move 1', 'switch 2'], ['move 1', 'move 1']], 0, '1,2,3,13');
  const { sets, formatid } = game, turns = splitTurns(battleLines(game.observed));
  const slots = sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: 'p' + (s + 1), name })));
  const index = turns[4].length - 1, expected = turns[4][index];
  const { hits, chains, splits } = await readHits({ built: game }, slots, turns, 0, { turn: 4, index, expected, actual: expected });
  for (const set of sets.flat()) set.level = 100;
  sets[1][1].ivs.hp = 31;
  const model = new Battle({ formatid });
  try {
    const fit = fitHits(model, hits, sets, { training: trainingFor(formatid), fixed: () => false, health: true, near: true,
      chains, splits, steps: 512 });
    assert.equal(fit.unfit, 0);
    for (const { slot: { s, i }, patch } of fit) Object.assign(sets[s][i], patch);
  } finally { model.destroy(); }
  const { report } = await reconstruct({ ...game, packedTeams: sets.map(team => Teams.pack(team)) });
  assert(report.complete, JSON.stringify(report.diffs[0]));
};
