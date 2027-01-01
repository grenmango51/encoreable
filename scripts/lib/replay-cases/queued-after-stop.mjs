import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Paralysis hides the first choice. The second actor checks a
  // choice that never runs. Thunder Wave and Dragon Claw sort alike.
  const game = played('gen9doublesou', [
    [{ species: 'Kingambit', ability: 'Defiant', item: 'Black Glasses', nature: 'Adamant', evs: { atk: 252 }, moves: ['Kowtow Cleave', 'Sucker Punch'] },
      { species: 'Gouging Fire', ability: 'Protosynthesis', moves: ['Howl', 'Breaking Swipe', 'Heat Crash', 'Burning Bulwark'] }],
    [{ species: 'Snorlax', ability: 'Thick Fat', moves: ['Amnesia'] },
      { species: 'Dragonite', ability: 'Multiscale', moves: ['Thunder Wave', 'Extreme Speed', 'Dragon Claw', 'Dragon Dance'] }],
  ], ['team 12', 'team 12'], [['move 1 2, move 1', 'move 1, move 1 2'], ['move 2 2, move 4', 'move 1, move 3 2']], 0, '1,2,3,2');
  assert(game.observed.includes('|cant|p1b: Gouging Fire|par'));
  assert(game.observed.includes('|faint|p2b: Dragonite'));
  const { report } = await reconstruct({
    ...game, packedTeams: game.sets.map(team => Teams.pack(team)), guessed: ['p1', 'p2'],
    maxVariants: 24, maxProbes: 32, maxBacktracks: 0, maxDieBacktracks: 0,
    stopAtMismatch: true, fixedReadings: true, directed: 0.03,
  });
  assert(report.complete, JSON.stringify(report.diffs[0]));
};
