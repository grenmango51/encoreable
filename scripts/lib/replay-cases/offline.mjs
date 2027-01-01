import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  const team = [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'] }];
  const game = played('gen9ou', [team, team], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  for (const reason of ['lost by being offline too long', 'lost by being banned', 'was disqualified from the tournament']) {
    const observed = [...game.observed, '|player|p1|', `|-message|A ${reason}.`, '|win|B'];
    const built = await reconstruct({ ...game, observed, packedTeams: game.sets.map(t => Teams.pack(t)), maxVariants: 1, maxBacktracks: 0 });
    assert(built.report.complete, JSON.stringify(built.report.diffs));
    assert(built.inputLog.includes('>forcelose p1'));
  }
};
