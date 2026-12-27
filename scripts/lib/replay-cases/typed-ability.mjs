export const battles = [{
  formatid: 'gen3ou',
  teams: [
    [{ species: 'Hariyama', ability: 'Thick Fat', nature: 'Bold', moves: ['Hidden Power Ghost'], evs: { hp: 4, atk: 96, def: 232 } }],
    [{ species: 'Gengar', ability: 'Levitate', moves: ['Will-O-Wisp'] }],
  ],
  lead: ['move 1', 'move 1'], choices: [],
  guess: sets => Object.assign(sets[0][0], { ability: 'Guts', moves: ['Hidden Power Dark'] }),
  maxTrials: 5,
}];
