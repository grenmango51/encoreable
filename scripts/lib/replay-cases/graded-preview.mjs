import assert from 'node:assert/strict';
import { gradingOrder } from '../replay-grade.mjs';

export default ({ played, readOff }) => {
  const game = played('gen9ou', [
    [{ species: 'Zamazenta', ability: 'Dauntless Shield', moves: ['Protect'] },
     { species: 'Greninja', ability: 'Battle Bond', moves: ['Protect'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
  ], ['team 21', 'team 1'], [['move 1', 'move 1']], 0);
  const slots = readOff(game)[0];
  assert.equal(slots[0].boxes.maskedForm, 'Zamazenta-*');
  assert.equal(slots[1].species, 'Greninja');
  assert.equal(game.sets[0][1].species, 'Greninja-Bond');
  assert.deepEqual(gradingOrder(game.sets[0], slots), game.sets[0]);
};
