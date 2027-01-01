// A hit too weak for its roll to leave anything still takes 1 HP, whatever the die. Where the percentage stays the same
// the hit before it has to leave room for that.
export const battles = ['1', '2', '5'].map(seed => ({
  formatid: 'gen3ou',
  known: true,
  teams: [
    [{ species: 'Sceptile', ability: 'Overgrow', evs: { atk: 252, hp: 4 }, moves: ['Frustration', 'Leaf Blade'] }],
    [{ species: 'Tyranitar', ability: 'Sand Stream', evs: { hp: 252 }, moves: ['Dragon Dance'] }],
  ],
  lead: [],
  choices: [['move 2', 'move 1'], ['move 1', 'move 1'], ['move 1', 'move 1']],
  seed: `${seed},5,6,7`,
  maxTrials: 3,
}));
