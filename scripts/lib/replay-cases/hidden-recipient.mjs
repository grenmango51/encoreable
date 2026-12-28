export const battles = [{
  formatid: 'gen9doublesou',
  teams: [
    [{ species: 'Hypno', ability: 'Inner Focus', moves: ['Role Play'] },
     { species: 'Sinistcha', ability: 'Hospitality', moves: ['Rage Powder'] }],
    [{ species: 'Mabosstiff', ability: 'Guard Dog', moves: ['Endure'] },
     { species: 'Muk-Alola', ability: 'Power of Alchemy', moves: ['Curse'] }],
  ],
  lead: ['team 12', 'team 12'],
  choices: [['move 1 2, move 1', 'move 1, move 1']],
  // The failed move line names neither the target nor its ability.
  guess([, [, muk]]) { muk.ability = 'Poison Touch'; },
  maxTrials: 10,
}];
