import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';
import { trainingFor } from '../replay-teams.mjs';
import { clearCensus, takeCensus } from '../inference/census.mjs';
import { fitHits, readHits } from '../inference/hit-fit.mjs';

const { Battle, Teams } = createRequire(import.meta.url)('pokemon-showdown');

async function measure(game, steps) {
  const { formatid, sets } = game;
  const built = await reconstruct({ ...game, packedTeams: sets.map(t => Teams.pack(t)) });
  assert(built.report.complete);
  const turns = splitTurns(battleLines(game.observed)), turn = turns.length - 1;
  const slots = sets.map(([set], s) => ({ s, i: 0, side: 'p' + (s + 1), name: set.species, max: null }));
  const { hits, chains } = await readHits({ built }, slots, turns, 0, { turn, index: turns[turn].length });
  const model = new Battle({ formatid }), training = trainingFor(formatid);
  for (const [set] of sets) set.level = 100;
  let calls = 0;
  const rows = new Set(), shared = new Set();
  for (const { exact } of hits) if (exact?.amounts) {
    const amounts = exact.amounts;
    exact.amounts = (...args) => {
      calls++;
      const row = amounts(...args);
      rows.add(row);
      if (exact.of) shared.add(row);
      return row;
    };
  }
  clearCensus();
  try {
    fitHits(model, hits, sets, { training, fixed: () => false, health: true, chains, steps });
  } finally { model.destroy(); }
  const { counts } = takeCensus();
  return { counts, calls, rows: rows.size, shared: shared.size };
}

export default async ({ played }) => {
  const game = played('gen9ou', [
    [{ species: 'Garchomp', ability: 'Rough Skin', moves: ['Iron Head'], evs: { atk: 252 } }],
    [{ species: 'Corviknight', ability: 'Pressure', moves: ['Drill Peck'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1']], 0);
  const { counts } = await measure(game, 256);
  assert.equal(counts['hit fits'], 1);
  assert.equal(counts['hit fit annealing steps'], 256);
  assert(counts['hit fit constraint scores'] > 0);
  assert(counts['hit fit constraint scores reused'] > 0);
  assert(counts['hit fit roll queries'] > counts['hit fit roll cache misses']);
  assert(counts['hit fit HP path queries'] > counts['hit fit HP chains scanned']);

  // The damage and the recovery both need the same roll. Even
  // with several such pairs, their HP paths can reuse the rows.
  const paired = played('gen3ou', [
    [{ species: 'Celebi', ability: 'Natural Cure', moves: ['Giga Drain'], evs: { hp: 252 } }],
    [{ species: 'Snorlax', ability: 'Immunity', moves: ['Body Slam'] }],
  ], ['move 1', 'move 1'], [['move 1', 'move 1'], ['move 1', 'move 1'], ['move 1', 'move 1']], 0);
  const { calls, rows, shared, counts: linked } = await measure(paired, 512);
  assert(linked['hit fit repeated HP inputs'] > 0);
  assert(shared > 0 && rows < calls / 2, `${rows} distinct rows for ${calls} queries, ${shared} shared`);
  assert(calls > 0 && calls < 3500, `${calls} damage tables for the linked hits`);
};
