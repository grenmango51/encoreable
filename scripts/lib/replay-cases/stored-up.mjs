/**
 * A move that stores up what its user takes and gives back twice as much (Bide): the rolls of the hits it took show
 * again on somebody else, as a sum where there were two. Without a preview both begin with their first move.
 */
const teams = [
  [{ species: 'Medicham', ability: 'Pure Power', item: 'Leftovers', moves: ['Bide', 'Brick Break'], evs: { hp: 84, spd: 104 } },
    { species: 'Snorlax', ability: 'Immunity', item: 'Leftovers', moves: ['Curse'] }],
  [{ species: 'Blissey', ability: 'Natural Cure', item: 'Leftovers', moves: ['Ice Beam', 'Calm Mind', 'Soft-Boiled'], evs: { def: 252, spa: 128 } },
    { species: 'Suicune', ability: 'Pressure', item: 'Leftovers', moves: ['Roar', 'Surf'], evs: { hp: 252, def: 48 } }],
];
const out = [['move 1', 'switch 2'], ['move 1', 'move roar'], ['move 1', 'move roar']];

export const battles = [['1,2,3,4', out], ['3,2,3,4', out], ['2,2,3,4', [['move 1', 'move icebeam'], ...out]], ['3,2,3,4', [['move 1', 'move icebeam'], ...out]]]
  .map(([seed, choices]) => ({ formatid: 'gen3ou', teams, lead: [], choices, channel: 0, seed, maxTrials: 2 }));
