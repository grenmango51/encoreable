import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';
import { battleLines } from '../protocol.mjs';

export default ({ played }) => {
  const format = 'gen9doublesou';
  const play = (id, target = 2) => battleLines(played(id, [
    [{ species: 'Slowking', ability: 'Regenerator', moves: ['Future Sight', 'Calm Mind'] },
      { species: 'Tyranitar', ability: 'Unnerve', moves: ['Protect', 'Crunch'] }],
    [{ species: 'Snorlax', ability: 'Gluttony', moves: ['Curse'] },
      { species: 'Pikachu', ability: 'Static', level: 5, moves: ['Growl'] }],
  ], ['team 12', 'team 12'], [
    [`move 1 ${target}, move 1`, 'move 1, move 1'], ['move 2, move 1', 'move 1, move 1'],
    ['move 2, move 2 2', 'move 1, move 1'],
  ], 0).observed);
  const now = play(format);
  const old = now.filter(line => line !== '|-hint|Future Sight did not hit because the target is fainted.');
  assert.equal(now.length, old.length + 1);
  const then = lines => formatWhenPlayed(format, ['|t:|1733224621', ...lines]);
  const earlier = then(old);
  assert.deepEqual(play(earlier), old);
  assert.deepEqual(play(earlier, 1), play(format, 1));
  assert.deepEqual(play(then(now)), now);
  assert.deepEqual(play(formatWhenPlayed(format, ['|t:|1735333000', ...old])), now);
};
