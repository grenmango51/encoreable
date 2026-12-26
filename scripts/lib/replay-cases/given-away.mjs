// Pelipper was hit to where the Sitrus Berry it was guessed to hold gets eaten, and the log shows none. Without the berry the
// next one to move is still the wrong one, as Pelipper is quick by a Choice Scarf. Only the berry is certain to be wrong.
export const battles = [{
  formatid: 'gen9doublesou',
  teams: [
    [{ species: 'Garchomp', ability: 'Rough Skin', nature: 'Jolly', evs: { atk: 252, spe: 252 }, moves: ['Rock Tomb', 'Protect'] }, { species: 'Rillaboom', ability: 'Overgrow', nature: 'Adamant', evs: { hp: 252 }, moves: ['Knock Off', 'Protect'] }],
    [{ species: 'Pelipper', item: 'Choice Scarf', ability: 'Keen Eye', nature: 'Modest', evs: { spa: 252, spe: 200 }, moves: ['Icy Wind'] }, { species: 'Blissey', ability: 'Healer', nature: 'Calm', evs: { hp: 252, spd: 252 }, moves: ['Protect', 'Calm Mind'] }],
  ],
  seed: [1, 2, 3, 5],
  lead: ['team 12', 'team 12'],
  choices: [['move 1 1, move 1 2', 'move 1, move 2'], ['move 1 1, move 2', 'move 1, move 2']],
  guess: ([[garchomp], [pelipper]]) => { garchomp.nature = 'Adamant'; pelipper.item = 'Sitrus Berry'; },
  most: 260,
}];
