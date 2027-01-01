// A Sucker Punch fails at the one that protects itself, and only an attack that is too slow to
// show leaves the other target where the replay has it. So two choices that are not shown have
// to be right together, whatever the second Protect in a row draws.
export const battles = ['3551,10921,17,9', '15838,12850,2,9', '7919,39193,1,9', '47514,38550,6,9'].map(seed => ({
  formatid: 'gen9doublesou', known: true,
  teams: [
    [{ species: 'Delphox', ability: 'Blaze', moves: ['Heat Wave', 'Protect'], evs: { spa: 252, spe: 252 } },
      { species: 'Kingambit', ability: 'Defiant', moves: ['Sucker Punch', 'Swords Dance'], evs: { hp: 252 } }],
    [{ species: 'Sableye', level: 49, ability: 'Prankster', moves: ['Quash', 'Encore', 'Rain Dance', 'Foul Play'], ivs: { spe: 0 } },
      { species: 'Pelipper', ability: 'Keen Eye', moves: ['Protect', 'Hurricane'] }],
  ],
  lead: ['team 12', 'team 12'], choices: [['move 2, move 2', 'move 1 1, move 1'], ['move 1, move 1 2', 'move 4 1, move 1']], seed,
  most: 2,
}));
