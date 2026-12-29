// Removing the wrong weather ability exposes a priority guess on another Pokémon.
export const battles = [{
  formatid: 'gen9doublesou', channel: 0, seed: '1,2,3,4', maxTrials: 6,
  teams: [
    [{species: 'Dragapult', item: '', ability: 'Infiltrator', nature: 'Timid', evs: {spe: 252}, moves: ['Light Screen']},
      {species: 'Whimsicott', item: '', ability: 'Infiltrator', nature: 'Calm', evs: {hp: 252}, moves: ['Tailwind']}],
    [{species: 'Snorlax', item: '', ability: 'Thick Fat', nature: 'Serious', evs: {hp: 252}, moves: ['Amnesia']},
      {species: 'Clefable', item: '', ability: 'Magic Guard', nature: 'Serious', evs: {hp: 252}, moves: ['Calm Mind']},
      {species: 'Pelipper', item: '', ability: 'Rain Dish', nature: 'Serious', evs: {hp: 252}, moves: ['Hurricane']}],
  ],
  lead: ['team 12', 'team 123'], choices: [['move 1, move 1', 'move 1, switch 3']],
  guess: sets => {
    sets[0].find(set => set.species === 'Whimsicott').ability = 'Prankster';
    sets[1].find(set => set.species === 'Pelipper').ability = 'Drizzle';
  },
}];
