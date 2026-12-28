export const battles = [{
  formatid: 'gen9doublesou',
  teams: [
    [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] },
      { species: 'Torkoal', ability: 'White Smoke', moves: ['Iron Defense'] },
      { species: 'Pincurchin', level: 5, ability: 'Electric Surge', moves: ['Recover'] }],
    [{ species: 'Grimmsnarl', ability: 'Prankster', moves: ['Taunt', 'Bulk Up'] },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
  ],
  lead: ['team 123', 'team 12'],
  choices: [['switch 3, move 1', 'move 1 1, move 1'], ['move 1, move 1', 'move 2, move 1']],
  guess([[, , user]]) {
    user.moves = ['Spark'];
    user.boxes.standIns = user.moves;
  },
  maxTrials: 4,
}];
