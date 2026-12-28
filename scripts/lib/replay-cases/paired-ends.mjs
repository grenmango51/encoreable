export const battles = [{
  formatid: 'gen3ou', channel: -1, seed: '3,2,3,4',
  teams: [
    [{ species: 'Swampert', gender: 'F', nature: 'Bold', ability: 'Torrent', item: 'Leftovers',
      moves: ['Toxic'], evs: { hp: 248, def: 252 } }],
    [{ species: 'Starmie', nature: 'Timid', ability: 'Natural Cure', moves: ['Rapid Spin'],
      evs: { hp: 252 }, ivs: { atk: 0 } }],
  ],
  lead: ['move 1', 'move 1'], choices: [], maxTrials: 30,
  guess([[target], [user]]) {
    Object.assign(target, { nature: undefined, evs: undefined });
    Object.assign(user, { nature: undefined, evs: undefined });
  },
}];
