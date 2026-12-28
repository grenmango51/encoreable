import assert from 'node:assert/strict';

export const battles = [{
  formatid: 'gen9doublesou',
  teams: [
    [{ species: 'Hatterene', ability: 'Magic Bounce', moves: ['Protect', 'Calm Mind'], teraType: 'Psychic' },
      { species: 'Indeedee-F', ability: 'Own Tempo', moves: ['Trick Room', 'Helping Hand'] }],
    [{ species: 'Indeedee', ability: 'Psychic Surge', moves: ['Imprison', 'Trick Room', 'Protect'] },
      { species: 'Garchomp', ability: 'Rough Skin', moves: ['Swords Dance'] }],
  ],
  lead: ['team 12', 'team 12'],
  choices: [['move 1, move 1', 'move 1, move 1'], ['move 2 terastallize, move 2 -1', 'move 3, move 1']],
  guess([, [user]]) {
    assert.equal(user.moves[0], 'Imprison');
    user.moves.push('Calm Mind');
    user.boxes.standIns = ['Calm Mind'];
  },
  maxTrials: 4,
}];
