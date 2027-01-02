// No line says how much a Substitute has left. That one hit broke it says how much the others took, and that
// it still stood how little: the rolls of them all have to add up.
export const battles = [6, 8, 18, 21].map(n => ({
  formatid: 'gen9ou', known: true,
  teams: [
    [{ species: 'Snorlax', ability: 'Thick Fat', moves: ['Substitute', 'Curse'], evs: { hp: 60 } }],
    [{ species: 'Umbreon', ability: 'Inner Focus', moves: ['Moonlight', 'Dark Pulse'], nature: 'Serious', evs: { hp: 252 } }],
  ],
  lead: ['team 1', 'team 1'], choices: [['move 1', 'move 1'], ['move 2', 'move 2'], ['move 2', 'move 2'], ['move 2', 'move 2']], seed: `${n},5,6,7`, most: 4,
}));
