import assert from 'node:assert/strict';

export const battles = [{
  formatid: 'gen9ou',
  teams: [
    [{ species: 'Mew', ability: 'Synchronize', moves: ['Imprison', 'Transform'] }],
    [{ species: 'Garganacl', ability: 'Purifying Salt', moves: ['Protect', 'Stealth Rock', 'Salt Cure'] }],
  ],
  lead: ['team 1', 'team 1'],
  choices: [['move 1', 'move 1'], ['move 2', 'move 2']],
  guess([[user]]) {
    // At selection the choice must still be legal. Only after the
    // faster actor copies it does the simulator refuse it by name.
    assert.deepEqual(user.boxes.shownMoves, ['Imprison', 'Transform']);
    user.moves.push('Stealth Rock');
    user.boxes.standIns = ['Stealth Rock'];
  },
  most: 4,
}];
