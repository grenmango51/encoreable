// Both replacements have to change order, and an item on the faster
// one would still suppress the first effect even in the right order.
export const battles = ['Sticky Web', 'Spikes'].map(hazard => ({
  formatid: 'gen9nationaldex', channel: 0, maxTrials: 12,
  teams: [
    [{ species: 'Smeargle', ability: 'Own Tempo', moves: [hazard], nature: 'Jolly', evs: { spe: 252 } },
      { species: 'Gyarados', ability: 'Intimidate', moves: ['Waterfall'], nature: 'Brave', ivs: { spe: 0 } }],
    [{ species: 'Metagross', ability: 'Clear Body', moves: ['Explosion'], evs: { atk: 252 } },
      { species: 'Skeledirge', ability: 'Unaware', moves: ['Torch Song'], nature: 'Timid', evs: { spe: 252 } }],
  ],
  lead: ['team 12', 'team 12'], choices: [['move 1', 'move 1'], ['switch 2', 'switch 2']],
  guess(sets) {
    for (const team of sets) Object.assign(team[1], { nature: 'Serious', evs: { hp: 252 }, ivs: { spe: 31 } });
    sets[1][1].item = 'Heavy-Duty Boots';
  },
}));
