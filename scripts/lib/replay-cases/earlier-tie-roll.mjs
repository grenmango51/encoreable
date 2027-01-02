// The tie is visible only on turn three. Fitting it leaves the first damage bar as it was, but
// takes a point from the heal after it.
export const battles = [{
  formatid: 'gen9championsnationaldex', teams: [
    [{ species: 'Mew', ability: 'Synchronize', moves: ['Psychic', 'Calm Mind'], evs: { hp: 24, spe: 16 } }],
    [{ species: 'Mew', ability: 'Synchronize', moves: ['Grassy Terrain', 'Calm Mind'], evs: { hp: 3, spe: 16 } }],
  ], lead: ['team 1', 'team 1'], choices: [['move 1', 'move 2'], ['move 2', 'move 1'], ['move 2', 'move 2']], seed: '1,2,3,29',
  guess: ([, [mew]]) => { mew.evs = { ...mew.evs, spe: 15 }; }, maxTrials: 10,
}];
