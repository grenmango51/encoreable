// The attacker touched two possible donors after consuming its item.
// Both the attacker and the real donor switched before the first loss.
// An earlier contact must leave the item with the donor.
export const battles = [{
  formatid: 'gen9ou',
  teams: [
    [{ species: 'Slither Wing', ability: 'Protosynthesis', item: 'Booster Energy', moves: ['Flame Charge', 'U-turn'] },
     { species: 'Mew', level: 1, ability: 'Synchronize', item: 'Heavy-Duty Boots', moves: ['Calm Mind', 'Pound'] }],
    [{ species: 'Gliscor', ability: 'Poison Heal', moves: ['Swords Dance'] },
     { species: 'Clefable', ability: 'Magic Guard', item: 'Sticky Barb', moves: ['Calm Mind'] }],
  ],
  lead: ['team 21', 'team 21'],
  choices: [['move 1', 'move 1'], ['move 2', 'move 1'], ['switch 2', 'switch 2'],
    ['move 1', 'move 1'], ['move 2', 'switch 2'], ['switch 2', ''], ['switch 2', 'switch 2']],
  guess([[, first], [other, donor]]) {
    first.item = '';
    donor.ability = 'Unaware';
    other.item = '';
    donor.item = 'Heavy-Duty Boots';
  },
  maxTrials: 24,
}];
