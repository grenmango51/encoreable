import assert from 'node:assert/strict';
import { gradingOrder } from '../replay-grade.mjs';

export default () => {
  const team = ['Dugtrio', 'Starmie', 'Charizard'].map(species => ({ species }));
  const unseen = { species: 'Charizard', boxes: { species: 'assumed' } };
  const ordered = gradingOrder(team, [team[0], team[2], unseen]);
  assert.deepEqual(ordered, [team[0], team[2], team[1]]);
  assert.equal(team[1].species, 'Starmie');
};
