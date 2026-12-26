// Thunderclap failed on a Gardevoir that had chosen Trick Room and fainted before it. The Choice Specs it was guessed to hold
// would have locked it into the attack it used before.
export const battles = [{
  formatid: 'gen9doublesou',
  teams: [
    [{ species: 'Iron Treads', ability: 'Quark Drive', nature: 'Jolly', item: 'Booster Energy', evs: { hp: 4, spe: 252 }, moves: ['Ice Spinner', 'Protect'] }, { species: 'Gardevoir', ability: 'Synchronize', nature: 'Modest', evs: { spa: 252 }, moves: ['Dazzling Gleam', 'Trick Room'] }],
    [{ species: 'Raging Bolt', ability: 'Protosynthesis', nature: 'Modest', item: 'Booster Energy', evs: { spa: 252 }, moves: ['Thunderclap', 'Protect'] }, { species: 'Ursaluna', ability: 'Guts', nature: 'Adamant', item: 'Flame Orb', evs: { atk: 252, spe: 100 }, moves: ['Earthquake', 'Protect'] }],
  ],
  lead: ['team 12', 'team 12'],
  choices: [['move 2, move 1', 'move 2, move 2'], ['move 1 1, move 2', 'move 1 2, move 1']],
  guess: ([[, gardevoir]]) => { Object.assign(gardevoir, { item: 'Choice Specs', nature: 'Careful', evs: { hp: 4, atk: 0, def: 0, spa: 0, spd: 252, spe: 0 }, moves: ['Dazzling Gleam', 'Moonblast'] }).boxes.standIns = ['Moonblast']; },
  most: 40,
}];
