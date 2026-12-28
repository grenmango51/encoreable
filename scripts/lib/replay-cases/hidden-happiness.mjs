// The same Attack has to fit both hits. Neither end of the happiness
// range gives the second move the power the replay needs.
export const battles = [
  ['Return', 99], ['Frustration', 92],
].map(([move, happiness]) => ({
  formatid: 'gen9nationaldex', channel: 0, seed: '1,2,3,4', maxTrials: 12,
  teams: [
    [{ species: 'Lopunny', ability: 'Limber', nature: 'Adamant', happiness,
      evs: { hp: 252, atk: 252 }, moves: ['Strength', move] }],
    [{ species: 'Slowbro', ability: 'Oblivious', nature: 'Bold',
      evs: { hp: 252, def: 252 }, moves: ['Trick Room'] }],
  ],
  lead: ['team 1', 'team 1'], choices: [['move 1', 'move 1'], ['move 2', 'move 1']],
}));
