export const battles = [{
  // The guessed ability returns the berry. Its replacement changes
  // an earlier order, so the trial must revisit the holder's Speed.
  formatid: 'gen9nationaldex',
  teams: [
    [{ species: 'Crobat', ability: 'Inner Focus', nature: 'Jolly', evs: { spe: 252 }, moves: ['Nasty Plot', 'Toxic'] }],
    [{ species: 'Tropius', ability: 'Chlorophyll', nature: 'Naive', evs: { hp: 252 }, item: 'Lum Berry', moves: ['Sunny Day', 'Growth'] }],
  ],
  lead: ['team 1', 'team 1'],
  choices: [['move 1', 'move 1'], ['move 2', 'move 2']],
  guess(sets) {
    Object.assign(sets[1][0], { ability: 'Harvest', evs: { ...sets[1][0].evs, spe: 252 } });
  },
  maxTrials: 12,
}];
