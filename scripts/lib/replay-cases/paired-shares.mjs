import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readHits } from '../inference/hit-fit.mjs';
import { hpAt } from '../replay-teams.mjs';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';

const { Battle, Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  const both = ['move 1', 'move 1'];
  const game = played('gen9ou', [
    [{ species: 'Iron Hands', ability: 'Quark Drive', nature: 'Adamant', moves: ['Drain Punch'] }],
    [{ species: 'Ursaluna', ability: 'Guts', evs: { spe: 252 }, moves: ['Earthquake'] }],
  ], ['team 1', 'team 1'], [both, both], 0);
  const turns = splitTurns(battleLines(game.observed));
  const slots = game.sets.map(([{ name }], s) => ({ s, i: 0, side: 'p' + (s + 1), name }));
  const built = await reconstruct({ ...game, packedTeams: game.sets.map(team => Teams.pack(team)) });
  assert(built.report.complete);
  const index = turns[2].findIndex(x => x.startsWith('|-heal|'));
  const line = turns[2][index];
  const { hits } = await readHits({ built }, slots, turns, 0, { turn: 2, index, expected: line, actual: line });
  const shares = hits.filter(hit => hit.given?.slot === slots[1] && hit.target === slots[0]);
  assert.equal(shares.length, 2);
  // The last heal alone accepts a smaller maximum. The first
  // needs more HP even with every roll of the earlier hit available.
  const fits = max => shares.map(({ exact }) => {
    const [low, high] = exact.room(max);
    return exact.amounts(1).flat().some(by => low <= by && by <= high);
  });
  assert.deepEqual(fits(shares[0].max), [true, true]);
  const model = new Battle({ formatid: game.formatid });
  try {
    const set = { ...game.sets[0][0], level: 100 };
    assert.deepEqual(fits(hpAt(model, model.dex.species.get(set.species), set, 184)), [false, true]);
  } finally { model.destroy(); }
};
