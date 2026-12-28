// The copy still has the original ability when the other actor has
// already Mega Evolved. Its own Scarf has to work for it to leave first.
export const battles = [{
  formatid: 'gen9nationaldex',
  teams: [
    [{ species: 'Lopunny', item: 'Lopunnite', ability: 'Cute Charm', moves: ['Protect', 'Return'] },
     { species: 'Raichu', ability: 'Static', moves: ['Growl'] }],
    [{ species: 'Ditto', ability: 'Imposter', item: 'Choice Scarf', moves: ['Transform'] },
     { species: 'Pikachu', ability: 'Static', moves: ['Growl'] }],
  ],
  lead: ['team 12', 'team 12'], choices: [['move 1 mega', 'move 2'], ['switch 2', 'switch 2']],
  guess(sets) {
    Object.assign(sets[0][0], { ability: 'Klutz', item: 'Lopunnite' });
    sets[1][0].item = 'Choice Scarf';
  },
  maxTrials: 30,
}];
