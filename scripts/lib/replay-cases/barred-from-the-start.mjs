// One that struggles from its first turn on and shows no move of its own. Only what it holds together
// with what it knows says why, and the guess has neither.
export const battles = [{
  formatid: 'gen9doublesou',
  teams: [
    [{ species: 'Dondozo', ability: 'Oblivious', item: 'Assault Vest', moves: ['Curse', 'Rest', 'Yawn', 'Sleep Talk'] },
      { species: 'Blastoise', ability: 'Torrent', item: 'Leftovers', moves: ['Protect', 'Withdraw'] }],
    [{ species: 'Typhlosion', ability: 'Blaze', item: 'Leftovers', moves: ['Defense Curl', 'Protect'] },
      { species: 'Sinistcha', ability: 'Heatproof', item: 'Leftovers', moves: ['Calm Mind', 'Protect'] }],
  ],
  lead: ['team 12', 'team 12'],
  choices: [['move 1, move 2', 'move 1, move 1'], ['move 1, move 2', 'move 1, move 1']],
  guess: sets => { Object.assign(sets[0][0], { item: 'Choice Band', moves: ['Aqua Tail', 'Avalanche', 'Body Press'] }); sets[0][0].boxes.standIns = sets[0][0].moves; },
  maxTrials: 6,
  // Found at once, before all else that could be combined runs into the limit.
  probes: 200,
}];
