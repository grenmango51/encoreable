export const battles = [{
  formatid: 'gen3ou',
  teams: [
    [{ species: 'Flygon', ability: 'Levitate', item: 'Leftovers', moves: ['Substitute', 'Protect'], ivs: { spe: 20 }, evs: { hp: 4 } },
      { species: 'Ursaring', ability: 'Guts', item: 'Leftovers', moves: ['Protect'], nature: 'Hasty', evs: { spe: 252 } }],
    [{ species: 'Celebi', ability: 'Natural Cure', item: 'Leftovers', moves: ['Substitute', 'Psychic', 'Ancient Power'], ivs: { spe: 20 }, evs: { hp: 4 } }],
  ],
  lead: ['move 1', 'move 1'], choices: [['move 2', 'move 2'], ['switch 2', 'move 3']],
  guess([[flygon, ursaring], [celebi]]) {
    flygon.evs.spe = celebi.evs.spe = 112;
    delete ursaring.nature;
  },
  most: 6,
}];
