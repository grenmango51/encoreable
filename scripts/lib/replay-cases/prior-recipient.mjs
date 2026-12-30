// A guessed item can make a smaller Deoxys heal Corviknight
// to the same 97%. The later drain on Deoxys needs a larger maximum.
export const battles = [{
  formatid: 'gen9ou', seed: '1,2,3,1', maxTrials: 4,
  teams: [
    [{ species: 'Breloom', ability: 'Technician', moves: ['Leech Seed'] },
      { species: 'Corviknight', ability: 'Mirror Armor', moves: ['Iron Defense'] },
      { species: 'Iron Valiant', ability: 'Quark Drive', item: 'Booster Energy',
        nature: 'Jolly', evs: { atk: 252, spe: 252 }, moves: ['Drain Punch'] }],
    [{ species: 'Deoxys-Speed', ability: 'Pressure', nature: 'Naive', evs: { hp: 160, def: 12 }, moves: ['Stealth Rock', 'Spikes'] },
      { species: 'Umbreon', ability: 'Synchronize', moves: ['Wish'] }],
  ],
  lead: ['team 123', 'team 12'],
  choices: [['move 1', 'move 1'], ['switch 2', 'move 2'], ['switch 3', 'switch 2'], ['move 1', 'switch 2']],
  guess: ([[, receiver], [donor]]) => {
    receiver.item = 'Big Root';
    donor.ivs = { hp: 17 };
    donor.evs = {};
  },
}];
