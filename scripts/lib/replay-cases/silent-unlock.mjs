// Petal Dance locked Lilligant in for two turns, and with its Own Tempo no line says that it ended: the next move is
// another one. Only the die that drew the length, thrown on turn 1, is wrong then.
export const battles = [{
  formatid: 'gen9ou',
  teams: [
    [{ species: 'Lilligant', ability: 'Own Tempo', nature: 'Timid', evs: { spa: 252, spe: 252 }, moves: ['Petal Dance', 'Pollen Puff'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', nature: 'Calm', evs: { hp: 252, spd: 252 }, moves: ['Soft-Boiled', 'Protect'] }],
  ],
  lead: ['team 1', 'team 1'],
  choices: [['move 1', 'move 1'], ['move 1', 'move 1'], ['move 2', 'move 1'], ['move 2', 'move 1']],
  guess: ([[lilligant]]) => { lilligant.ability = 'Chlorophyll'; },
  most: 160,
}];
