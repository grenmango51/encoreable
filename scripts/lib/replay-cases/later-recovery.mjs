// The first hit and the first recovery match with 324 HP. A second
// recovery behind a shield needs another maximum and a refitted hit.
export const battles = [{
  formatid: 'gen9nationaldex', seed: '1,2,3,8', teams: [
    [{ species: 'Braviary-Hisui', ability: 'Sheer Force', item: 'Life Orb', nature: 'Modest',
      evs: { hp: 248, spa: 76, spd: 8 }, moves: ['Heat Wave'] }],
    [{ species: 'Aegislash', ability: 'Stance Change', item: 'Leftovers', nature: 'Adamant',
      evs: { hp: 248, atk: 252, spd: 4 }, moves: ['Toxic', "King's Shield"] }],
  ], lead: ['team 1', 'team 1'], choices: [['move 1', 'move 1'], ['move 1', 'move 2']], maxTrials: 4,
  guess: sets => { sets[0][0].item = 'Life Orb'; },
}];
