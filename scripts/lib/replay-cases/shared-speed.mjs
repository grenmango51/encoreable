// The two come in either order, so they are equally fast. One of them is two stages up, which
// leaves only every other Speed for it, and some of what the other can have falls in between.
export const battles = [{
  formatid: 'gen9ou', teams: [
    [{ species: 'Weavile', ability: 'Pressure', moves: ['Swords Dance'], evs: { spe: 216 } }],
    [{ species: 'Corviknight', ability: 'Pressure', moves: ['Agility', 'Iron Defense'] }],
  ], lead: ['team 1', 'team 1'], choices: [['move 1', 'move 1'], ...Array(6).fill(['move 1', 'move 2'])],
  guess: ([[weavile], [corviknight]]) => {
    weavile.evs = { ...weavile.evs, spe: 0 };
    corviknight.evs = { ...corviknight.evs, spe: 4 };
  }, maxTrials: 12,
}];
