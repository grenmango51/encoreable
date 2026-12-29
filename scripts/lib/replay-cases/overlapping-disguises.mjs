import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played, readOff }) => {
  // Both active slots show the same name. The first possible singer
  // is revealed in the other slot before the singer switches out.
  const user = { ability: 'Illusion', nature: 'Timid', evs: { spa: 252, spe: 252, hp: 4 } };
  const game = played('gen9doublesou', [
    [{ species: 'Zorua', ...user, moves: ['Snarl', 'Helping Hand', 'Fake Tears'] },
      { species: 'Zoroark-Hisui', ...user, moves: ['Hyper Voice', 'Dark Pulse'] },
      { species: 'Pikachu', ability: 'Static', moves: ['Protect'] },
      { species: 'Whimsicott', ability: 'Prankster', moves: ['Tailwind'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind', 'Flamethrower'] },
      { species: 'Snorlax', ability: 'Thick Fat', moves: ['Curse'] }],
  ], ['team 3214', 'team 12'], [
    ['switch 3, move 1', 'move 2 1, move 1'], ['move 1, switch 4', 'move 1, move 1'],
    ['move 2 -2, move 1', 'move 1, move 1'], ['move 3 2, switch 4', 'move 2 2, move 1'],
    ['move 2 -2, move 2 1', 'move 1, move 1'],
  ], 0);
  const [read] = readOff(game);
  for (const set of read.slice(0, 2)) {
    assert(set.moves.includes('Hyper Voice'));
    assert(!set.boxes.shownMoves.includes('Hyper Voice'));
  }
  // The fifth suggested move belongs to the user revealed on re-entry.
  assert(read[1].moves.includes('Dark Pulse'));
  const [own, foe] = game.sets;
  const trial = own.map((mon, i) => i < 2 ? { ...mon, moves: read[i].moves } : mon);
  const built = await reconstruct({ ...game, packedTeams: [Teams.pack(trial), Teams.pack(foe)],
    guessed: ['p1'], fixedReadings: true, stopAtMismatch: true, maxProbes: 100 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
