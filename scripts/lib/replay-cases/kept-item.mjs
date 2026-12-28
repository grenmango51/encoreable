export const battles = [{
  formatid: 'gen9ou',
  teams: [
    [{ species: 'Scizor', ability: 'Technician', item: 'Heavy-Duty Boots', moves: ['U-turn'], evs: { hp: 252, atk: 252 } },
     { species: 'Weavile', ability: 'Pressure', level: 1, item: 'Heavy-Duty Boots', moves: ['Knock Off'], evs: { hp: 252, atk: 252 } }],
    [{ species: 'Clefable', ability: 'Magic Guard', item: 'Sticky Barb', moves: ['Calm Mind'] }],
  ],
  lead: ['team 12', 'team 1'], choices: [['move 1', 'move 1'], ['switch 2', ''], ['move 1', 'move 1']],
  guess(sets) {
    sets[0][0].item = '';
    sets[0][1].item = 'Heavy-Duty Boots';
  },
  maxTrials: 8,
}, {
  formatid: 'gen9ou',
  teams: [
    [{ species: 'Scizor', ability: 'Technician', item: 'Heavy-Duty Boots', moves: ['U-turn'], evs: { hp: 252, atk: 252 } },
     { species: 'Blissey', ability: 'Natural Cure', item: 'Leftovers', moves: ['Calm Mind'] }],
    [{ species: 'Clefable', ability: 'Magic Guard', item: 'Sticky Barb', moves: ['Trick'] }],
  ],
  lead: ['team 12', 'team 1'], choices: [['move 1', 'move 1'], ['switch 2', '']],
  guess(sets) {
    sets[0][0].item = '';
  },
  maxTrials: 8,
}];
