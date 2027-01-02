// A cure of the whole team names them in the order they stand in. The hits of a Beat Up, each about as strong as the
// next here, only make one order likelier than another.
export const battles = [{
  formatid: 'gen9ou',
  teams: [
    [{ species: 'Weavile', ability: 'Pressure', item: 'Heavy-Duty Boots', evs: { hp: 252 }, moves: ['Beat Up', 'Protect'] },
      { species: 'Arcanine', ability: 'Intimidate', item: 'Heavy-Duty Boots', moves: ['Protect'] },
      { species: 'Garchomp', ability: 'Rough Skin', item: 'Heavy-Duty Boots', moves: ['Protect'] },
      { species: 'Blissey', ability: 'Natural Cure', item: 'Leftovers', moves: ['Heal Bell', 'Soft-Boiled'] }],
    [{ species: 'Toxapex', ability: 'Limber', item: 'Black Sludge', evs: { hp: 252, def: 252 }, moves: ['Toxic', 'Recover'] }],
  ],
  lead: ['team 1342', 'team 1'],
  choices: [['move 1', 'move 2'], ['switch Garchomp', 'move 1'], ['switch Arcanine', 'move 1'], ['switch Garchomp', 'move 2'], ['switch Weavile', 'move 2'], ['switch Blissey', 'move 2'], ['move 1', 'move 2'], ['move 2', 'move 2']],
  maxTrials: 4,
}];
