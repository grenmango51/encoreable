import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { clearCensus, takeCensus } from '../inference/census.mjs';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // The draw preparing the second move and its damage roll can both
  // have to change. These teams already have the right spreads.
  clearCensus();
  for (const seed of [1, 2, 4, 7]) {
    const game = played('gen9ou', [
      [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Present'], evs: { atk: 252 }, nature: 'Adamant' }],
      [{ species: 'Great Tusk', ability: 'Protosynthesis', moves: ['Bulk Up'], evs: { hp: 252 }, nature: 'Adamant' }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1']], 0, seed + ',2,3,4');
    const { report } = await reconstruct({ ...game, packedTeams: game.sets.map(team => Teams.pack(team)),
      directed: 0.03, maxProbes: 96, maxBacktracks: 0, maxDieBacktracks: 0, stopAtMismatch: true, fixedReadings: true });
    assert(report.complete, JSON.stringify([seed, report.diffs[0]]));
  }
  const { counts } = takeCensus();
  assert(counts['turn probes reset'] > 0);
  if (process.env.ENCOREABLE_VERIFY_PROBES) {
    assert.equal(counts['turn probe resets verified'], counts['turn probes reset']);
  }
};
