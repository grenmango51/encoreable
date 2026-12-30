// Give the first flinching Pokémon an item and Speed that put it ahead of the second.
export const battles = [{
  formatid: 'gen9doublesou', channel: 0, seed: '1,2,3,4', maxTrials: 9,
  teams: [
    [{species: 'Pelipper', item: 'Choice Scarf', ability: 'Drizzle', nature: 'Timid', evs: {spe: 252}, moves: ['Hurricane', 'Wide Guard']},
      {species: 'Greninja', item: 'Weakness Policy', ability: 'Battle Bond', nature: 'Modest', evs: {spe: 252}, moves: ['Ice Beam', 'Protect']}],
    [{species: 'Grimmsnarl', item: '', ability: 'Prankster', nature: 'Adamant', evs: {spe: 252}, moves: ['Fake Out', 'Spirit Break']},
      {species: 'Persian-Alola', item: '', ability: 'Technician', nature: 'Modest', evs: {spe: 252}, moves: ['Fake Out', 'Taunt']}],
  ],
  lead: ['team 12', 'team 12'], choices: [['move 1 1, move 1 1', 'move 1 2, move 1 1']],
  guess: sets => {
    sets[0].find(set => set.species === 'Pelipper').item = 'Damp Rock';
    sets[0].find(set => set.species === 'Pelipper').evs = {spe: 0};
  },
}];
