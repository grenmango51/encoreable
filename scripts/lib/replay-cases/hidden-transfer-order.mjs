// Holding anything keeps the attack from transferring an item. Two
// different actors then need to move in the opposite order.
export const battles = [{
  formatid: 'gen9doublesou', maxTrials: 16,
  teams: [
    [{ species: 'Hoopa-Unbound', ability: 'Magician', item: 'Mental Herb', moves: ['Dark Pulse'], nature: 'Timid', evs: { spe: 252 } },
      { species: 'Incineroar', ability: 'Blaze', moves: ['Swords Dance'], evs: { hp: 252 } }],
    [{ species: 'Umbreon', ability: 'Synchronize', item: 'Leftovers', moves: ['Curse'], nature: 'Relaxed', evs: { hp: 252 } },
      { species: 'Ursaluna', ability: 'Guts', moves: ['Swords Dance'], evs: { spe: 252 } }],
  ],
  lead: ['team 12', 'team 12'],
  choices: [['move 1 1, move 1', 'move 1, move 1']],
  guess([[user], [, second]]) {
    user.item = '';
    second.evs = { hp: 252 };
  },
}];
