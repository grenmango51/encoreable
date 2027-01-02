// Ally Switch in a row goes by the chance of Protect, and one that holds with no ally left fails all the same.
// The line then names the move, which a chance that did not come up never does.
export const battles = ['1', '2', '3', '4', '5', '6'].map(seed => ({
  formatid: 'gen9doublesou',
  known: true,
  teams: [
    [
      { species: 'Jumpluff', ability: 'Chlorophyll', moves: ['Memento'] },
      { species: 'Houndstone', ability: 'Sand Rush', evs: { hp: 252 }, moves: ['Ally Switch', 'Protect'] },
    ],
    [
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'] },
      { species: 'Skarmory', ability: 'Sturdy', moves: ['Roost'] },
    ],
  ],
  lead: ['team 12', 'team 12'],
  choices: [['move 1 1, move 2', 'move 1, move 1'], ...Array(4).fill(['pass, move 1', 'move 1, move 1'])],
  seed: `${seed},5,6,7`,
  maxTrials: 2,
}));
