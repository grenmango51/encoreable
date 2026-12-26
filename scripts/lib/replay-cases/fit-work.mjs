import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';
import { trainingFor } from '../replay-teams.mjs';
import { clearCensus, takeCensus } from '../inference/census.mjs';
import { fitHits, readHits } from '../inference/hit-fit.mjs';

const { Battle, Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  const game = played('gen9ou', [
    [{ species: 'Garchomp', ability: 'Rough Skin', moves: ['Iron Head'], evs: { atk: 252 } }],
    [{ species: 'Corviknight', ability: 'Pressure', moves: ['Drill Peck'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1']], 0);
  const { formatid, sets } = game;
  const built = await reconstruct({ ...game, packedTeams: sets.map(t => Teams.pack(t)) });
  assert(built.report.complete);
  const turns = splitTurns(battleLines(game.observed)), turn = turns.length - 1;
  const slots = sets.map(([set], s) => ({ s, i: 0, side: 'p' + (s + 1), name: set.species, max: null }));
  const { hits, chains } = await readHits({ built }, slots, turns, 0, { turn, index: turns[turn].length });
  const model = new Battle({ formatid }), training = trainingFor(formatid);
  for (const [set] of sets) set.level = 100;
  clearCensus();
  try {
    const guess = structuredClone(sets);
    Object.assign(guess[0][0], { evs: { spe: 252 }, ivs: { atk: 0 } });
    const test = repair => fitHits(model, hits, guess, { training, fixed: () => false, health: true, chains, steps: 1, repair });
    // A deliberately short anneal needs its first chase to fit. A
    // retry of this same question need only do the annealing.
    assert(test(false).unfit > 0);
    assert.equal(test(true).unfit, 0);
    assert.equal(takeCensus().counts['hit fit chases skipped on retry'], 1);
    clearCensus();
    fitHits(model, hits, sets, { training, fixed: () => false, health: true, chains, steps: 256 });
  } finally { model.destroy(); }
  const { counts } = takeCensus();
  assert.equal(counts['hit fits'], 1);
  assert.equal(counts['hit fit annealing steps'], 256);
  assert(counts['hit fit constraint scores'] > 0);
  assert(counts['hit fit constraint scores reused'] > 0);
  assert(counts['hit fit roll queries'] > counts['hit fit roll cache misses']);
  assert(counts['hit fit HP path queries'] > counts['hit fit HP chains scanned']);
};
