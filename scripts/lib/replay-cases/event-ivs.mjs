// A low-level event with several fixed IVs. Perfect defaults and
// changing one stat at a time both fail validation.
export const battles = [{
  formatid: 'gen9ou',
  teams: [
    [{ species: 'Ogerpon', ability: 'Defiant', level: 20, gender: 'F', moves: ['Growth'],
      ivs: { hp: 31, atk: 31, def: 20, spa: 20, spd: 20, spe: 31 } }],
    [{ species: 'Pikachu', ability: 'Static', moves: ['Growl'] }],
  ],
  lead: ['team 1', 'team 1'], choices: [['move 1', 'move 1']], maxTrials: 2,
}];
