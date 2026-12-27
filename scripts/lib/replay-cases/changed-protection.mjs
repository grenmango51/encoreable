// The first hit can be explained by either a guessed item or an
// ability. A later switch needs the item slot for another purpose.
export const battles = [{
  formatid: 'gen9ou',
  teams: [
    [{ species: 'Tinkaton', ability: 'Own Tempo', evs: { hp: 252, atk: 252 }, moves: ['Fake Out', 'Stealth Rock', 'Swords Dance'] }],
    [{ species: 'Umbreon', ability: 'Inner Focus', item: 'Heavy-Duty Boots', moves: ['Calm Mind'] },
     { species: 'Pikachu', ability: 'Static', moves: ['Growl'] }],
  ],
  lead: ['team 1', 'team 12'], choices: [['move 1', 'move 1'], ['move 2', 'switch 2'], ['move 3', 'switch 2']],
  guess(sets) {
    sets[0][0].item = '';
    Object.assign(sets[1][0], { ability: 'Synchronize', item: 'Covert Cloak' });
  },
  maxTrials: 5,
}];
