import assert from 'node:assert/strict';

export const battles = [{
  formatid: 'gen9doublesou',
  teams: [
    [{ species: 'Blissey', ability: 'Natural Cure', level: 5, moves: ['Calm Mind'] },
      { species: 'Teddiursa', ability: 'Pickup', level: 5, moves: ['Protect', 'Scratch'] }],
    [{ species: 'Farigiraf', ability: 'Armor Tail', moves: ['Imprison', 'Hyper Voice', 'Nasty Plot'] },
      { species: 'Corviknight', ability: 'Pressure', moves: ['Hone Claws'] }],
  ],
  lead: ['team 12', 'team 12'],
  choices: [
    ['move 1, move 1', 'move 1, move 1'],
    ['move 1, move 1', 'move 3, move 1'],
    ['move 1, move 2 1', 'move 2, move 1'],
  ],
  guess([[, user], [foe]]) {
    // The foe's guessed Protect blocks the second choice. Removing
    // Scratch as well leaves only Protect before the double knockout.
    assert.deepEqual(user.boxes.shownMoves, ['Protect']);
    user.boxes.standIns = ['Scratch'];
    foe.moves.push('Protect');
    foe.boxes.standIns = ['Protect'];
  },
  maxTrials: 5,
}];
