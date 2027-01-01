// Mew sealed its own moves and then those of the Landorus it turned into. Incineroar used U-turn after that, so Landorus,
// which stood beside it, cannot know the U-turn it was guessed to have.
export const battles = [{
  formatid: 'gen9doublesou',
  teams: [
    [{ species: 'Mew', ability: 'Synchronize', nature: 'Jolly', evs: { hp: 252, spe: 252 }, moves: ['Imprison', 'Transform'] }, { species: 'Blissey', ability: 'Healer', nature: 'Calm', evs: { hp: 252, spd: 252 }, moves: ['Protect', 'Calm Mind'] }],
    [{ species: 'Landorus-Therian', ability: 'Intimidate', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Stealth Rock', 'Protect'] }, { species: 'Incineroar', ability: 'Intimidate', nature: 'Careful', evs: { hp: 252, spd: 252 }, moves: ['Fake Out', 'U-turn'] },
      { species: 'Hatterene', ability: 'Healer', nature: 'Calm', evs: { hp: 252, spd: 252 }, moves: ['Protect', 'Calm Mind'] }],
  ],
  lead: ['team 12', 'team 123'],
  choices: [['move 1, move 2', 'move 1, move 1 2'], ['move 2 1, move 2', 'move 1, move 1 2'], ['move 1, move 2', 'switch 3, move 2 1'], ['', 'pass, switch 3'], ['move 1, move 2', 'move 2, move 2']],
  guess: ([, [landorus]]) => { Object.assign(landorus, { moves: ['Stealth Rock', 'Protect', 'Earth Power', 'U-turn'] }).boxes.standIns = ['Earth Power', 'U-turn']; },
  most: 20,
}];

// A move can be accepted at the start of the turn, then stopped
// by the moves the opponent copied before it ran.
battles.push({
  ...battles[0],
  choices: [battles[0].choices[0], ['move 2 1, move 2', 'move 1, move 2 1'], ['', 'pass, switch 3']],
  maxTrials: 5,
});
