import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { chosenMovesMissing } from '../replay-source.mjs';

const { Dex } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played, readOff, searchReplay }) => {
  // One release is not even in the user's move pool. The other
  // is in its set, but the replay never showed it choosing it.
  for (const [seed, species, ability, move, moves] of [
    ['19,209,323,589', 'Dusclops', 'Pressure', 'Electro Shot', ['Metronome']],
    ['320,3520,5440,9920', 'Mew', 'Synchronize', 'Fly', ['Metronome', 'Fly']],
  ]) {
    const game = played('gen9ou', [
      [{ species, ability, item: 'Choice Band', moves }],
      [{ species: 'Slowpoke', ability: 'Own Tempo', moves: ['Amnesia'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1']], 0, seed);
    assert(game.observed.includes(`|move|p1a: ${species}|${move}||[still]`));
    const sets = readOff(game);
    assert.deepEqual(sets[0][0].boxes.shownMoves, ['Metronome']);
    assert.deepEqual(chosenMovesMissing(game.observed, 'p1', game.sets[0][0], { moves: ['Metronome'] }, Dex.forFormat(game.formatid)), []);
    sets[1] = game.sets[1];
    const { built } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 8 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
