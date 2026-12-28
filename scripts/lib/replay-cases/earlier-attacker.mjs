export const battles = [{
  formatid: 'gen9doublesou',
  teams: [
    [{ species: 'Kleavor', ability: 'Sheer Force', nature: 'Modest', evs: { hp: 252, spe: 6 }, moves: ['Lunge', 'Protect'] },
     { species: 'Araquanid', ability: 'Water Bubble', evs: { hp: 252, atk: 252, spe: 6 }, moves: ['Lunge', 'Protect'] }],
    [{ species: 'Volcanion', ability: 'Water Absorb', moves: ['Haze'] },
     { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
  ],
  lead: ['team 12', 'team 12'],
  choices: [['move 1 1, move 2', 'move 1, move 1'], ['move 2, move 1 1', 'move 1, move 1']],
  // The target did not avoid both drops. It was the first attacker
  // that suppressed its own secondary.
  guess([[source], [target]]) {
    source.ability = 'Sharpness';
    source.nature = 'Serious';
    target.item = 'Covert Cloak';
  },
  seed: '1,2,3,1',
  maxTrials: 8,
}];
