// Hatterene let Sweet Scent through, so it has no Magic Bounce. The trial that sends it back prints the move without its targets.
export const battles = [{
  formatid: 'gen9doublesou',
  teams: [
    [{ species: 'Illumise', ability: 'Prankster', moves: ['Sweet Scent', 'Protect'] }, { species: 'Landorus', ability: 'Sheer Force', moves: ['Protect', 'Substitute'] }],
    [{ species: 'Aipom', ability: 'Run Away', moves: ['Agility', 'Protect'] }, { species: 'Hatterene', ability: 'Healer', moves: ['Trick Room', 'Calm Mind'] }],
  ],
  lead: ['team 12', 'team 12'],
  choices: [['move 1, move 1', 'move 1, move 2']],
  guess: ([, [, hatterene]]) => { hatterene.ability = 'Magic Bounce'; },
  most: 40,
}];
