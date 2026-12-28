// The first hit already fits. A lower Attack IV on its user explains the later loss.
export const battles = [{
  formatid: 'gen9ou', maxTrials: 6,
  teams: [
    [{ species: 'Tentacruel', ability: 'Liquid Ooze', nature: 'Timid', evs: { spe: 252 }, ivs: { atk: 0 }, moves: ['Icy Wind'] }],
    [{ species: 'Arboliva', ability: 'Seed Sower', nature: 'Serious', evs: { hp: 252 }, moves: ['Strength Sap'] }],
  ],
  lead: ['team 1', 'team 1'], choices: [['move 1', 'move 1']],
  guess: sets => {
    Object.assign(sets[0][0], { nature: 'Timid', ivs: { atk: 31 }, ability: 'Liquid Ooze' });
    sets[1][0].evs = { hp: 252 };
  },
}];
