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
};
