// A lock that ends while its user is confused already prints nothing, so the trial still locks it on the next turn.
// The move that stands in the place of the refused choice is then followed by choices of the trial's own. What could
// have been chosen has to be asked before the stand-in is played, or the lock is never seen to be one turn too long.
export const battles = [14, 26, 41].map(seed => ({
  formatid: 'gen9ou',
  known: [true, true],
  maxTrials: 8,
  probes: 64,
  teams: [
    [{ species: 'Garchomp', ability: 'Rough Skin', moves: ['Outrage', 'Swords Dance', 'Earthquake', 'Stone Edge'], evs: { hp: 252, spd: 252 } }],
    [
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled', 'Thunder Wave'], nature: 'Bold', evs: { hp: 252, def: 252 } },
      { species: 'Pawmot', ability: 'Volt Absorb', moves: ['Thunder Punch', 'Protect'], nature: 'Jolly', evs: { hp: 252, spe: 252 } },
      { species: 'Skarmory', ability: 'Sturdy', moves: ['Roost', 'Body Press'], nature: 'Impish', evs: { hp: 252, def: 252 } },
    ],
  ],
  lead: ['team 1', 'team 123'],
  choices: [['move 1', 'switch 3'], ['move 1', 'move 1'], ['move 1', 'move 1'], ['move 1', 'move 1'], ['move 4', 'move 2'], ['move 4', 'move 1']],
  seed: `${seed},5,6,7`,
}));
