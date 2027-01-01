// The same holder needs the item on the first hit and ignores it on
// the second. A spread attack also has to fit the adjacent recipient.
export const battles = [
  ['Psychic', 'move 1 1', 4, 0, 0, 0],
  ['Dazzling Gleam', 'move 1', 6, 88, 184, 136],
].map(([move, use, seed, spa, hp, spd]) => ({
  formatid: 'gen9doublesou',
  teams: [
    [{ species: 'Gardevoir', ability: 'Synchronize', nature: 'Timid', moves: [move], evs: { hp: 252, spa } },
      { species: 'Weezing', ability: 'Neutralizing Gas', moves: ['Haze'] },
      { species: 'Slowbro', ability: 'Oblivious', moves: ['Protect'] }],
    [{ species: 'Golurk', ability: 'Klutz', item: 'Assault Vest', nature: 'Brave', moves: ['Shadow Punch'], evs: { hp, spd, def: 4 } },
      { species: 'Corviknight', ability: 'Pressure', moves: ['Iron Defense'] }],
  ],
  lead: ['team 123', 'team 12'],
  choices: [[use + ', move 1', 'move 1 2, move 1'], [use + ', switch 3', 'move 1 2, move 1']],
  seed: '1,2,3,' + seed,
  guess(sets) {
    Object.assign(sets[1][0], { ability: 'Iron Fist', item: 'Punching Glove' });
  },
  maxTrials: 36,
}));
