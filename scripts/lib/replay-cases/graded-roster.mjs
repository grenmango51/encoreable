import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { teamInLogOrder } from '../replay-teams.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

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
  const team = teamInLogOrder(game.formatid, Teams.pack(game.sets[0]), [lead, gap, shown], 'p1');
  assert.deepEqual(Teams.unpack(team).map(p => p.species), ['Skarmory', 'Celebi', 'Dugtrio']);
};
