// Under Trick Room Sneasler still comes first once its herb is gone, which no Speed of one with Unburden
// gives. There the slower goes first, so it takes an ability that makes it slower to put that right, even if
// that one throws a die more, after which the rest of the battle has others.
export const battles = ({ bench }) => [{
  formatid: 'gen9championsbssregmd', known: false, teams: [
    [{ species: 'Sneasler', ability: 'Poison Touch', item: 'White Herb', evs: { hp: 32 }, moves: ['Protect', 'Close Combat', 'Swords Dance'] }, ...bench, { species: 'Umbreon', ability: 'Inner Focus', evs: { hp: 32 }, moves: ['Protect'] }],
    [{ species: 'Farigiraf', ability: 'Cud Chew', evs: { hp: 32, def: 32 }, moves: ['Trick Room'] }, { species: 'Garchomp', ability: 'Rough Skin', nature: 'Jolly', evs: { hp: 32, spe: 32 }, moves: ['Swords Dance', 'Earthquake'] }, ...bench],
  ], lead: ['team 123', 'team 123'], choices: [['move 1', 'move 1'], ['move 2', 'switch 2'], ['move 3', 'move 1'], ['move 2', 'move 1']],
  guess: ([[sneasler]]) => { sneasler.ability = 'Unburden'; }, most: 12,
}];
