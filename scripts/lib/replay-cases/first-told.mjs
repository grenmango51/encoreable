// How long a confusion or a sleep lasts is drawn on the turn it begins. The
// turns after that can name it again, or throw no die at all.
export const battles = ({ bench, spare }) => ['1,2,3,4', '7,1,7,1'].flatMap(seed => [{
  formatid: 'gen9ou', known: true, seed, maxTrials: 12, lead: ['team 1', 'team 1'],
  teams: [[{ species: 'Umbreon', ability: 'Synchronize', moves: ['Confuse Ray', 'Moonlight'] }], [{ species: 'Mew', ability: 'Synchronize', moves: ['Calm Mind'] }]],
  choices: [['move 1', 'move 1'], ...Array(5).fill(['move 2', 'move 1'])],
}, {
  formatid: 'gen9championsbssregmd', known: true, seed, maxTrials: 12, lead: ['team 123', 'team 123'],
  teams: [[{ species: 'Umbreon', ability: 'Inner Focus', evs: { hp: 32 }, moves: ['Yawn', 'Moonlight'] }, ...bench, spare], [{ species: 'Milotic', ability: 'Marvel Scale', evs: { hp: 32 }, moves: ['Recover'] }, ...bench, spare]],
  choices: [['move 1', 'move 1'], ...Array(4).fill(['move 2', 'move 1'])],
}]);
