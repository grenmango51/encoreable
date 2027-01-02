// Increasing Attack changes the first HP figure and then knocks out
// a target that survived the second hit.
export const battles = [{
  formatid: 'gen9ou', channel: 1, lead: ['team 1', 'team 1'], choices: [['move 1', 'move 1'], ['move 1', 'move 1']], maxTrials: 3,
  teams: [
    [{ species: 'Garchomp', ability: 'Rough Skin', moves: ['Earthquake'], nature: 'Adamant', evs: { hp: 4 } }],
    [{ species: 'Snorlax', ability: 'Immunity', moves: ['Amnesia'], nature: 'Serious', evs: { hp: 4 } }],
  ],
  guess: sets => { sets[0][0].evs = { ...sets[0][0].evs, atk: 252 }; },
}];
