import assert from 'node:assert/strict';
import { gradingOrder } from '../replay-grade.mjs';

export default () => {
  const team = ['Dugtrio', 'Starmie', 'Charizard'].map(species => ({ species }));
  const unseen = { species: 'Charizard', boxes: { species: 'assumed' } };
  const ordered = gradingOrder(team, [team[0], team[2], unseen]);
  assert.deepEqual(ordered, [team[0], team[2], team[1]]);
  assert.equal(team[1].species, 'Starmie');
  // A party hit can put two unseen teammates between four public
  // entrances. The named members keep their own abilities.
  const roster = [
    ['Skarmory', 'Keen Eye'], ['Dugtrio', 'Arena Trap'], ['Starmie', 'Natural Cure'],
    ['Celebi', 'Natural Cure'], ['Exeggutor', 'Chlorophyll'], ['Snorlax', 'Immunity'],
  ].map(([species, ability]) => ({ species, ability }));
  const slots = ['Skarmory', 'Starmie', null, 'Snorlax', 'Dugtrio', null].map(species => species ? { species } : unseen);
  const aligned = gradingOrder(roster, slots);
  assert.deepEqual(aligned, [0, 2, 3, 5, 1, 4].map(i => roster[i]));
  assert.equal(aligned[4].ability, 'Arena Trap');
  assert.throws(() => gradingOrder(roster, slots.with(4, { species: 'Ditto' })), /No supplied team member/);
};
