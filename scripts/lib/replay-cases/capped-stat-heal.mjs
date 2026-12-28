// The target's special hit already fits. Its untrained Attack lets
// the heal reach 97% instead of full, leaving a separate item heal.
export const battles = [{
  formatid: 'gen9nationaldex', seed: '5,2,3,4', teams: [
    [{ species: 'Enamorus', nature: 'Timid', ability: 'Contrary', moves: ['Moonblast'],
      ivs: { atk: 0 }, evs: { spa: 252, spe: 252, spd: 4 } }],
    [{ species: 'Sinistcha', nature: 'Bold', ability: 'Heatproof', item: 'Leftovers',
      moves: ['Strength Sap'], evs: { hp: 252, def: 252, spd: 4 } }],
  ], lead: ['team 1', 'team 1'], choices: [['move 1', 'move 1']], maxTrials: 5,
  guess: sets => { sets[0][0].item = ''; sets[1][0].item = 'Leftovers'; },
}];
