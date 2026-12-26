import assert from 'node:assert/strict';
import { battleLines } from '../protocol.mjs';

export default ({ played, spare }) => {
  const { observed } = played('gen3ou', [
    [{ species: 'Breloom', ability: 'Effect Spore', moves: ['Spore'] }],
    [{ species: 'Snorlax', ability: 'Immunity', moves: ['Rest'] }, spare],
  ], ['move 1', 'move 1'], [['move 1', 'switch 2']], 0);
  const old = observed.filter(l => !l.startsWith('|-hint|Sleep Clause Mod '));
  assert.equal(old.length, observed.length - 1);
  assert(battleLines(observed).includes('|-message|Sleep Clause Mod activated.'));
  assert.deepEqual(battleLines(observed), battleLines(old));
};
