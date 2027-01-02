// A move that locks its user lasts two turns or three, and the line that ends it names no move. How
// long it lasts is drawn on the turn it began, which is not the turn before.
export const battles = [1, 2, 3, 4, 5, 6].map(n => ({
  formatid: 'gen9ou', known: true,
  teams: [
    [{ species: 'Dragonite', ability: 'Inner Focus', item: 'Leftovers', moves: ['Outrage', 'Extreme Speed'], evs: { spe: 252 } }],
    [{ species: 'Corviknight', ability: 'Pressure', item: 'Rocky Helmet', moves: ['Roost', 'Taunt'], nature: 'Relaxed', evs: { hp: 252, def: 252 } }],
  ],
  lead: ['team 1', 'team 1'], choices: [['move 2', 'move 1'], ['move 2', 'move 1'], ['move 1', 'move 1'], ['move 1', 'move 2'], ['move 1', 'move 1'], ['move 1', 'move 1'], ['move 1', 'move 1']], seed: `${n},5,6,7`, most: 9,
}));
