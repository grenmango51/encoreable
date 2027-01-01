// The first transfer fits without an item. The return drain needs
// different HP on both holders and the modifier on the earlier heal.
export const battles = [{
  formatid: 'gen9nationaldex',
  teams: [
    [{ species: 'Gallade', ability: 'Sharpness', item: 'Normalium Z', moves: ['Swords Dance', 'Drain Punch'], evs: { hp: 180, atk: 252 } }],
    [{ species: 'Whimsicott', ability: 'Prankster', item: 'Big Root', moves: ['Substitute', 'Leech Seed', 'Protect'], evs: { hp: 216, spe: 252 } }],
  ],
  lead: ['team 1', 'team 1'],
  choices: [['move 1 zmove', 'move 1'], ['move 2', 'move 2'], ['move 2', 'move 1'], ['move 2', 'move 3'],
    ['move 2', 'move 1'], ['move 2', 'move 3'], ['move 2', 'move 1']],
  guess(sets) {
    sets[1][0].evs.hp = 252;
  },
  maxTrials: 6,
}];
