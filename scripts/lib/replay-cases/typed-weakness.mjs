// Both variants print the same effectiveness line. Try the type
// matching both weaknesses before changing either spread.
export const battles = [{
  formatid: 'gen9nationaldex',
  teams: [
    [{ species: 'Victini', ability: 'Victory Star', moves: ['Hidden Power Flying'], evs: { spe: 4 } }],
    [{ species: 'Chesnaught', ability: 'Overgrow', moves: ['Spikes'], evs: { hp: 252 } }],
  ],
  lead: ['team 1', 'team 1'], choices: [['move 1', 'move 1']],
  guess: sets => { sets[0][0].moves = ['Hidden Power Ice']; },
  maxTrials: 2,
}];
