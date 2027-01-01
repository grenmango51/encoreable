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
}, {
  // The order against a third holder no longer fits once the
  // boost has to put both weather losses in order.
  formatid: 'gen9doublesou',
  teams: [
    [{ species: 'Latios', ability: 'Levitate', item: 'Choice Scarf', moves: ['Trick', 'Protect'] },
      { species: 'Jumpluff', ability: 'Chlorophyll', item: 'Choice Scarf', nature: 'Timid',
        evs: { spe: 252 }, moves: ['Memento'] },
      { species: 'Kommo-o', ability: 'Bulletproof', ivs: { spe: 0 }, nature: 'Brave', moves: ['Clangorous Soul'] }],
    [{ species: 'Tyranitar', ability: 'Sand Stream', moves: ['Iron Defense'] },
      { species: 'Excadrill', ability: 'Mold Breaker', moves: ['Protect'] }],
  ],
  lead: ['team 123', 'team 12'], choices: [
    ['move 1 1, move 1 1', 'move 1, move 1'], ['pass, switch 3', ''], ['move 2, move 1', 'move 1, move 1'],
  ],
  guess(sets) {
    Object.assign(sets[0][0], { ivs: { spe: 0 }, nature: 'Serious', evs: { spe: 32 } });
    sets[0][1].item = 'Focus Sash';
    Object.assign(sets[0][2], { ability: 'Overcoat', nature: 'Serious', ivs: {} });
  },
  maxTrials: 8,
}];
