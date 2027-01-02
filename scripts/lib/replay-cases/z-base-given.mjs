// Two moves of a given team become the same Z-Move. Only the damage tells which one was
// chosen, so the other one is tried although the turn stops on an HP figure.
export const battles = [{
  formatid: 'gen9nationaldex', known: true,
  teams: [
    [{ species: 'Dragonite', ability: 'Multiscale', item: 'Dragonium Z', moves: ['Draco Meteor', 'Dragon Claw'], evs: { atk: 252 } }],
    [{ species: 'Gliscor', ability: 'Hyper Cutter', item: 'Leftovers', moves: ['Swords Dance'], evs: { hp: 252 } }],
  ],
  lead: ['team 1', 'team 1'], choices: [['move 2 zmove', 'move 1']], seed: '1,2,3,4',
  most: 3,
}];
