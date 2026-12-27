import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  const game = played('gen3ou@@@+item:quickclaw', [
    [{ species: 'Magneton', ability: 'Magnet Pull', item: 'Quick Claw', moves: ['Thunder'] }],
    [{ species: 'Celebi', ability: 'Natural Cure', moves: ['Swords Dance'] }],
  ], ['move 1', 'move 1'], [], 0, '17,2,3,4');
  assert.equal(game.observed.find(l => l.startsWith('|move|')), '|move|p1a: Magneton|Thunder|p2a: Celebi|[miss]');
  // From the trial seed, the opponent acts first. The order draw alone
  // gives a hit. It takes the accuracy draw too to recover the first line.
  const built = await reconstruct({ ...game, packedTeams: game.sets.map(team => Teams.pack(team)),
    maxBacktracks: 0, maxDieBacktracks: 0, stopAtMismatch: true, fixedReadings: true });
  assert(built.report.complete);
};
