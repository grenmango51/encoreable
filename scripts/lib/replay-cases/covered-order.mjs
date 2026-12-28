// Once Chi-Yu loses its guessed Scarf, the earlier action still needs a flinch.
export const battles = [{
  formatid: 'gen9doublesou', maxTrials: 24,
  teams: [
    [{ species: 'Chi-Yu', item: '', ability: 'Beads of Ruin', nature: 'Timid', evs: { spe: 252 }, moves: ['Nasty Plot'] },
      { species: 'Rillaboom', item: '', ability: 'Grassy Surge', nature: 'Serious', evs: { hp: 252 }, moves: ['Fake Out'] }],
    [{ species: 'Kleavor', item: '', ability: 'Sharpness', nature: 'Serious', evs: { hp: 252 }, moves: ['Swords Dance'] },
      { species: 'Ribombee', item: 'Leftovers', ability: 'Sweet Veil', nature: 'Timid', evs: { spe: 252 }, moves: ['Sticky Web'] }],
  ],
  lead: ['team 12', 'team 12'], choices: [['move 1, move 1 2', 'move 1, move 1']],
  guess: sets => {
    sets[0][0].item = 'Choice Scarf';
    sets[1][1].ability = 'Shield Dust';
  },
}];
