// The first hit must leave both the recipient and its survival item intact for the exchange.
export const battles = [{
  formatid: 'gen9nationaldex', channel: 0, seed: '1,2,3,4', maxTrials: 8,
  teams: [
    [{ species: 'Ribombee', item: 'Focus Sash', ability: 'Shield Dust', nature: 'Timid',
      evs: { spd: 252, spe: 252 }, moves: ['Switcheroo'] }],
    [{ species: 'Glimmora', item: 'Choice Scarf', ability: 'Toxic Debris', nature: 'Timid',
      evs: { spe: 252 }, moves: ['Sludge Wave'], ivs: { spa: 0 } }],
  ],
  lead: ['team 1', 'team 1'], choices: [['move 1', 'move 1']],
  guess([[target], [user]]) {
    target.item = 'Focus Sash';
    user.item = 'Choice Scarf';
  },
}];
