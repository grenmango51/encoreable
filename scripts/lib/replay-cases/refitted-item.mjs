// Only once the hit fits does its line name the wrong item.
export const battles = [{
  formatid: 'gen9ou', teams: [
    [{ species: 'Donphan', ability: 'Sturdy', item: 'Choice Band', evs: { hp: 4 }, moves: ['Rapid Spin'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', evs: { def: 252 }, moves: ['Calm Mind'] }],
  ], lead: ['team 1', 'team 1'], choices: [['move 1', 'move 1']],
  guess: ([[donphan]]) => { donphan.item = 'Life Orb'; }, maxTrials: 10,
}];
