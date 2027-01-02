// At new maxima the first drain on each Substitute needs its own roll, and the next drain takes
// what that roll left of it.
const cycle = [['move 1', 'move 1'], ['move 2', 'move 2'], ['move 2', 'move 2']];
export const battles = [{
  formatid: 'gen9ou', teams: [
    [{ species: 'Zamazenta', ability: 'Dauntless Shield', moves: ['Substitute', 'Iron Defense'], evs: { hp: 188, spe: 252 } }],
    [{ species: 'Tropius', gender: 'F', ability: 'Harvest', moves: ['Substitute', 'Giga Drain'], evs: { hp: 60, spa: 40, spe: 4 } }],
  ], lead: ['team 1', 'team 1'], choices: [...cycle, ...cycle], seed: '2,2,3,4',
  guess: ([[zamazenta], [tropius]]) => {
    zamazenta.evs = { ...zamazenta.evs, hp: 60 };
    tropius.evs = { ...tropius.evs, hp: 0, spa: 0 };
  }, maxTrials: 30,
}];
