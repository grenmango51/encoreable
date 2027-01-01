// The first attacker can take an item on contact and faint before
// it is shown. Restoring the donor alone leaves the same omission.
export const battles = [{
  formatid: 'gen9ou',
  teams: [
    [{ species: 'Starly', level: 1, ability: 'Keen Eye', item: 'Heavy-Duty Boots', moves: ['Quick Attack'] },
     { species: 'Slither Wing', ability: 'Protosynthesis', item: 'Booster Energy', moves: ['Flame Charge', 'U-turn'],
       evs: { hp: 252, atk: 252, spe: 6 } }],
    [{ species: 'Clefable', ability: 'Magic Guard', item: 'Sticky Barb', moves: ['Moonblast', 'Calm Mind'] },
     { species: 'Gliscor', ability: 'Poison Heal', moves: ['Swords Dance'], evs: { hp: 252, atk: 252, spe: 6 } }],
  ],
  lead: ['team 12', 'team 12'],
  choices: [['move 1', 'move 1'], ['switch 2', ''], ['move 1', 'switch 2'], ['move 2', 'switch 2']],
  guess([[first], [donor, other]]) {
    first.item = '';
    donor.item = 'Heavy-Duty Boots';
    other.item = '';
  },
  maxTrials: 8,
}];
