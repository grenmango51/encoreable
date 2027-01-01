// One that is confused already tires of its move without a word. That it then leaves the field, or chooses
// another move, says how long the move lasted, and that was drawn on the turn it began.
export const battles = [14, 15, 16, 26].map(n => ({
  formatid: 'gen9ou', known: true,
  teams: [
    [{ species: 'Dragonite', ability: 'Inner Focus', moves: ['Outrage', 'Roost'] }, { species: 'Skarmory', ability: 'Sturdy', moves: ['Roost'] }],
    [{ species: 'Toxapex', ability: 'Regenerator', moves: ['Recover'], nature: 'Bold', evs: { hp: 252, def: 252 } }],
  ],
  lead: ['team 12', 'team 1'], choices: [['move 1', 'move 1'], ['move 1', 'move 1'], ['move 1', 'move 1'], ['move 1', 'move 1'], ['switch 2', 'move 1'], ['move 1', 'move 1']], seed: `${n},5,6,7`, most: 6,
}));
