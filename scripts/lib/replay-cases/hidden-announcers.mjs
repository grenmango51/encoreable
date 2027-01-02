// Three leads were guessed an ability that announces itself, and the log shows none. To change one only brings up
// the line of the next, so each has to go in turn, and no two changes together get past the opening.
export const battles = [{
  formatid: 'gen9doublesou',
  teams: [
    [
      { species: 'Sneasler', ability: 'Unburden', moves: ['Protect'] },
      { species: 'Sinistcha', ability: 'Hospitality', moves: ['Protect'] },
    ],
    [
      { species: 'Staraptor', ability: 'Reckless', moves: ['Protect'] },
      { species: 'Sneasler', ability: 'Poison Touch', moves: ['Protect'] },
    ],
  ],
  lead: ['team 12', 'team 12'],
  choices: [['move 1, move 1', 'move 1, move 1']],
  guess: ([ours, theirs]) => { for (const [set, ability] of [[ours[0], 'Pressure'], [theirs[0], 'Intimidate'], [theirs[1], 'Pressure']]) set.ability = ability; },
  maxTrials: 4,
}];
