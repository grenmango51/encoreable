// Where an attack is that much smaller than the defence, its damage is nothing before Showdown adds 2, and the hit takes 1.
// Four such hits after an Endeavor tell the maximum: the guess is 24 short.
export const battles = [{
  formatid: 'gen9nationaldex',
  teams: [
    [{ species: 'Onix', ability: 'Sturdy', item: 'Eviolite', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Stealth Rock', 'Screech', 'Toxic', 'Rest'] }],
    [{ species: 'Starly', ability: 'Keen Eye', level: 1, nature: 'Timid', ivs: { atk: 0 }, evs: {}, moves: ['Endeavor', 'Quick Attack', 'Protect', 'Roost'] }],
  ],
  lead: ['team 1', 'team 1'], choices: [['move 1', 'move 1'], ['move 1', 'move 2'], ['move 1', 'move 2'], ['move 1', 'move 2'], ['move 1', 'move 2']],
  guess: sets => { sets[0][0].evs = { hp: 156, def: 252 }; },
  maxTrials: 5,
}];
