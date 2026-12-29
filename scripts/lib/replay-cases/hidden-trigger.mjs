export const battles = [{
  formatid: 'gen9doublesou', maxTrials: 8,
  teams: [
    [{ species: 'Landorus', ability: 'Sand Force', item: 'Life Orb', nature: 'Modest', evs: { spa: 192, spe: 252 }, moves: ['Sandsear Storm'] },
      { species: 'Toxapex', ability: 'Regenerator', moves: ['Haze'] }],
    [{ species: 'Sableye', ability: 'Prankster', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Calm Mind'] },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Protect'] }],
  ],
  lead: ['team 12', 'team 12'], choices: [['move 1, move 1', 'move 1, move 1']],
  guess: ([[user], [target]]) => {
    Object.assign(user, { nature: 'Timid', ability: 'Sheer Force' });
    target.item = 'Sitrus Berry';
  },
}];
