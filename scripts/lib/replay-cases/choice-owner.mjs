import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { chosenMoveLines, chosenMovesMissing } from '../replay-source.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

const { Dex } = createRequire(import.meta.url)('pokemon-showdown');

export default ({ played, bench, spare }) => {
  const formatid = 'gen9championsou', dex = Dex.forFormat(formatid);
  const play = move => played(formatid, [
    [{ species: 'Corviknight', ability: 'Pressure', moves: ['Iron Defense'], evs: { hp: 32 } }, ...bench,
      spare],
    [{ species: 'Zoroark-Hisui', ability: 'Illusion', evs: { hp: 32 }, moves: ['Substitute', 'Bitter Malice'] }, ...bench.filter(m => m.species !== 'Charizard'), spare,
      { species: 'Charizard', ability: 'Blaze', evs: { hp: 32 }, moves: ['Dragon Dance', move] }],
  ], ['team 123456', 'team 123456'], [
    ['move 1', 'move 1'], ['move 1', 'move 2'], ['move 1', 'switch 6'], ['move 1', 'move 1'],
  ], 0);
  const game = play('Substitute');
  assert(verifiedReplay(game.observed, play('Roost').observed).match);
  assert(game.observed.some(l => l.startsWith('|move|p2a: Charizard|Substitute')));
  assert(!game.observed.some(l => l.startsWith('|replace|')));
  const lines = chosenMoveLines(game.observed, formatid);
  const missing = (i, ...moves) => chosenMovesMissing(lines, 'p2', game.sets[1][i], { moves }, dex);
  // Both may carry the move. Only the disguised user chose it.
  assert.deepEqual(missing(5, 'Dragon Dance'), []);
  assert.deepEqual(missing(0, 'Bitter Malice'), ['Substitute']);
  assert.deepEqual(missing(5), ['Dragon Dance']);
};
