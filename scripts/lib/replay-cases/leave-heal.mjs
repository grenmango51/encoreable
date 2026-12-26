export const battles = [{
  formatid: 'gen9championsnationaldex',
  teams: [
    [{ species: 'Tornadus-Therian', ability: 'Regenerator', moves: ['Substitute'], evs: { spe: 32 } },
      { species: 'Blissey', evs: { hp: 32 }, ability: 'Natural Cure', moves: ['Protect'] }],
    [{ species: 'Garchomp', ability: 'Rough Skin', moves: ['Protect'], evs: { spe: 32 } },
      { species: 'Skarmory', evs: { hp: 32 }, ability: 'Sturdy', moves: ['Protect'] }],
  ],
  lead: ['team 12', 'team 12'],
  choices: [['move 1', 'move 1'], ['switch 2', 'switch 2']],
  guess(sets) { sets[1][0].item = 'Choice Scarf'; },
  maxTrials: 12,
}];
