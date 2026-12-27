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

  // Reserve every visible member even if an earlier gap guesses its species.
  const roster = [
    ['Skarmory', 'Keen Eye'], ['Dugtrio', 'Arena Trap'], ['Starmie', 'Natural Cure'],
    ['Celebi', 'Natural Cure'], ['Exeggutor', 'Chlorophyll'], ['Snorlax', 'Immunity'],
  ].map(([species, ability]) => ({ species, ability, moves: ['Toxic'], nature: 'Serious', evs: { hp: 252 } }));
  const unseen = { species: 'Snorlax', boxes: { species: 'assumed' } };
  const slots = [roster[0], roster[2], unseen, roster[5], roster[1], gap];
  const align = order => Teams.unpack(teamInLogOrder('gen3ou', Teams.pack(roster), order, 'p1'));
  const identity = ({ species, ability }) => [species, ability];
  assert.deepEqual(align(slots).map(identity), [0, 2, 3, 5, 1, 4].map(i => identity(roster[i])));
  assert.throws(() => align(slots.with(4, { species: 'Ditto' })), /Ditto/);
};
