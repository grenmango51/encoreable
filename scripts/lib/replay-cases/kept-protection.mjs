// The unannounced item keeps the goggles on Milotic through the hit.
export const battles = [{
  formatid: 'gen9doublesou', maxTrials: 16,
  teams: [
    [{ species: 'Hoopa-Unbound', item: 'Clear Amulet', ability: 'Magician', evs: { spe: 252 }, moves: ['Psychic'] },
      { species: 'Tyranitar', ability: 'Sand Stream', moves: ['Protect'] }],
    [{ species: 'Milotic', item: 'Safety Goggles', ability: 'Competitive', moves: ['Haze'] },
      { species: 'Garchomp', ability: 'Rough Skin', moves: ['Protect'] }],
  ],
  lead: ['team 12', 'team 12'], choices: [['move 1 1, move 1', 'move 1, move 1']],
  guess: sets => {
    sets[0][0].item = '';
    sets[1][0].item = '';
  },
}];
