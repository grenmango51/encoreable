/**
 * Two poisoned ones at the end of a turn, one of whom its poison heals: that line names its ability and not what was
 * put in order. The play shows that the poison printed it, so it says who is faster, as nothing else here does.
 */
const teams = [
  [{ species: 'Zangoose', ability: 'Toxic Boost', item: 'Toxic Orb', moves: ['Swords Dance', 'Close Combat'], nature: 'Jolly', evs: { hp: 4, atk: 252, spe: 252 } },
    { species: 'Toxapex', ability: 'Regenerator', moves: ['Recover'] }],
  [{ species: 'Corviknight', ability: 'Pressure', moves: ['Roost'] },
    { species: 'Gliscor', ability: 'Poison Heal', item: 'Toxic Orb', moves: ['Protect', 'Earthquake'], nature: 'Impish', evs: { hp: 252, def: 252 } }],
];
const choices = [['move swordsdance', 'move roost'], ['move closecombat', 'switch 2'], ['move swordsdance', 'move protect'], ['move swordsdance', 'move protect']];

export const battles = [{ formatid: 'gen9ou', teams, lead: ['team 12', 'team 12'], choices, channel: 0, seed: '1,2,3,4', maxTrials: 2,
  guess: ([, [, gliscor]]) => Object.assign(gliscor, { nature: 'Jolly', evs: { hp: 4, def: 252, spe: 252 } }) },
// And the other way about: the one it heals is the faster.
{ formatid: 'gen9ou', lead: ['team 12', 'team 12'], choices, channel: 0, seed: '1,2,3,4', maxTrials: 2,
  teams: [[{ ...teams[0][0], nature: 'Adamant', evs: { hp: 252, atk: 252 } }, teams[0][1]], teams[1]],
  guess: ([[zangoose]]) => Object.assign(zangoose, { nature: 'Jolly', evs: { hp: 4, atk: 252, spe: 252 } }) }];
