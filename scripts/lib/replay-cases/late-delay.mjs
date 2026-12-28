import assert from 'node:assert/strict';
import { battleLines } from '../protocol.mjs';

export default ({ played }) => {
  const spare = { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] };
  const { observed } = played('gen9ou', [
    [{ species: 'Alomomola', ability: 'Regenerator', moves: ['Wish', 'Protect'] }, spare],
    [{ species: 'Slowking', ability: 'Regenerator', moves: ['Future Sight', 'Calm Mind'] }, spare],
  ], ['team 12', 'team 12'], [
    ...Array.from({ length: 254 }, () => ['switch 2', 'switch 2']),
    ['move 2', 'move 1'], ['move 1', 'move 2'], ['move 1', 'move 1'],
  ], 0);
  const old = observed.filter(line => !line.startsWith('|-hint|A previous '));
  assert.equal(observed.length, old.length + 2);
  const current = battleLines(observed);
  assert.deepEqual(current, battleLines(old));
  assert.equal(current.filter(l => l.startsWith('|-hint|In Gen 8+,')).length, 2);
  assert.equal(current.filter(l => l.startsWith('|-fail|')).length, 2);
};
