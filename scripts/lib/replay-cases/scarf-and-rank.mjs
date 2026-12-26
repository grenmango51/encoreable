// Gardevoir goes ahead of Whimsicott, which is faster than Salamence: that takes a Choice Scarf, and a Whimsicott without
// the Prankster it was guessed to have. Neither shows anything without the other.
export const battles = [{
  formatid: 'gen9doublesou',
  teams: [
    [{ species: 'Salamence', ability: 'Moxie', nature: 'Jolly', evs: { spe: 252 }, moves: ['Hyper Voice', 'Protect'] }, { species: 'Blissey', ability: 'Healer', nature: 'Calm', evs: { hp: 252, spd: 252 }, moves: ['Calm Mind', 'Protect'] }],
    [{ species: 'Whimsicott', ability: 'Infiltrator', nature: 'Timid', evs: { hp: 4, spe: 252 }, moves: ['Tailwind', 'Charm'] }, { species: 'Gardevoir', ability: 'Telepathy', nature: 'Modest', item: 'Choice Scarf', evs: { spa: 252, spe: 252 }, moves: ['Dazzling Gleam', 'Protect'] }],
  ],
  lead: ['team 12', 'team 12'],
  choices: [['move 1, move 1', 'move 1, move 1'], ['move 2, move 1', 'move 2 2, move 1'], ['move 1, move 1', 'move 2 2, move 1']],
  guess: ([, [whimsicott, gardevoir]]) => { whimsicott.ability = 'Prankster'; gardevoir.evs = { ...gardevoir.evs, hp: 200, spe: 56 }; },
  most: 100,
}];
