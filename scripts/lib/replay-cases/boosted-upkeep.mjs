export const battles = [{
  // The guessed ability spares the second holder. Changing it
  // restores the weather loss ahead of the first holder's instead.
  formatid: 'gen9doublesou',
  teams: [
    [{ species: 'Latios', ability: 'Levitate', moves: ['Protect'] },
      { species: 'Kommo-o', ability: 'Bulletproof', ivs: { spe: 0 }, nature: 'Brave', moves: ['Clangorous Soul'] }],
    [{ species: 'Tyranitar', ability: 'Sand Stream', moves: ['Protect'] },
      { species: 'Excadrill', ability: 'Mold Breaker', moves: ['Protect'] }],
  ],
  lead: ['team 12', 'team 12'], choices: [['move 1, move 1', 'move 1, move 1']], channel: 0,
  guess: sets => Object.assign(sets[0][1], { ability: 'Overcoat', nature: 'Serious', ivs: {} }),
  maxTrials: 5,
}];
