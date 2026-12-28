import assert from 'node:assert/strict';
import { gradingOrder } from '../replay-grade.mjs';

export default async ({ played, readOff }) => {
  const game = played('gen3ou', [
    [{ species: 'Skarmory', ability: 'Keen Eye', moves: ['Spikes'] },
      { species: 'Dugtrio', ability: 'Arena Trap', moves: ['Earthquake'] },
      { species: 'Celebi', ability: 'Natural Cure', moves: ['Psychic'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
  ], ['switch 2', 'move 1'], [['move 1', 'move 1']], 0);
  // A party estimate can put the unseen member between two known
  // ones. Revealing its species must leave Dugtrio in its graded slot.
  const [lead, shown, gap] = readOff(game)[0];
  assert.equal(gap.boxes.species, 'assumed');
  const team = gradingOrder(game.sets[0], [lead, gap, shown]);
  assert.deepEqual(team.map(p => p.species), ['Skarmory', 'Celebi', 'Dugtrio']);

  // Reserve later visible members before assigning either gap, even
  // when an earlier placeholder guessed a visible member's species.
  const roster = [...game.sets[0], ...game.sets[1]];
  const guessed = { boxes: gap.boxes, species: shown.species };
  const slots = [lead, guessed, shown, gap];
  assert.deepEqual(gradingOrder(roster, slots), [roster[0], roster[2], roster[1], roster[3]]);
  assert.throws(() => gradingOrder(roster, slots.with(2, { species: 'Ditto' })), /Ditto/);
};
