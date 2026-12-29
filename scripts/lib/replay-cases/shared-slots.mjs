import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played, readOff }) => {
  // All three appear as Mew. Zoroark's disguise breaks, then
  // Zorua uses one move on each of two visits and leaves unseen.
  const game = played('gen9nationaldex', [
    [{ species: 'Zorua', ability: 'Illusion', moves: ['Knock Off', 'Memento'] },
      { species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Nasty Plot', 'Shadow Ball', 'Hyper Voice'] },
      { species: 'Ditto', ability: 'Limber', moves: ['Transform'] },
      { species: 'Mew', ability: 'Synchronize', moves: ['Block', 'Imprison', 'Transform'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Water Gun', 'Growl'] }],
  ], ['team 2134', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2'], ['move 3', 'move 2'],
    ['switch 2', 'move 2'], ['move 1', 'move 2'], ['switch 3', 'move 2'], ['switch 3', 'move 2'],
    ['move 2', 'move 2'], ['switch 4', ''], ['move 1', 'move 2'], ['move 2', 'move 2'], ['move 3', 'move 2']], 0);
  const [guessed] = readOff(game);
  assert(guessed[0].boxes.assumedMoves.includes('Knock Off'));
  assert(guessed[3].boxes.assumedMoves.includes('Imprison'));
  const trial = game.sets[0].map((set, i) => ({ ...set, moves: guessed[i].moves }));
  const packedTeams = [Teams.pack(trial), Teams.pack(game.sets[1])];
  const { report } = await reconstruct({ ...game, packedTeams, maxVariants: 1, maxBacktracks: 0 });
  assert(report.complete, JSON.stringify(report.diffs[0]));
};
