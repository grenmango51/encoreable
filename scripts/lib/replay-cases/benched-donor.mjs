// The attacker touched two possible donors after consuming its item.
// Both the attacker and the real donor switched before the first loss.
export const battles = [{
  formatid: 'gen9ou',
  teams: [
    [{ species: 'Slither Wing', ability: 'Protosynthesis', item: 'Booster Energy', moves: ['Flame Charge', 'U-turn'] },
     { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
    [{ species: 'Gliscor', ability: 'Poison Heal', moves: ['Swords Dance'] },
     { species: 'Clefable', ability: 'Magic Guard', item: 'Sticky Barb', moves: ['Calm Mind'] }],
  ],
  lead: ['team 12', 'team 12'],
  choices: [['move 1', 'move 1'], ['move 2', 'switch 2'], ['switch 2', ''], ['switch 2', 'switch 2']],
  guess([, [other, donor]]) {
    other.item = '';
    donor.item = 'Heavy-Duty Boots';
  },
  maxTrials: 12,
}];
