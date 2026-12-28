// The status took hold, but never cost HP. Without Friend Guard the
// earlier hit needs a different defence on the holder's ally.
export const battles = ['Flame Orb', 'Toxic Orb'].map(item => ({
  formatid: 'gen9doublesou', maxTrials: 5,
  teams: [
    [{ species: 'Clefairy', item, ability: 'Magic Guard', moves: ['Calm Mind'] },
      { species: 'Slowking', ability: 'Regenerator', evs: { hp: 252, def: 180 }, moves: ['Calm Mind'] }],
    [{ species: 'Amoonguss', ability: 'Regenerator', moves: ['Growth'] },
      { species: 'Rillaboom', ability: 'Grassy Surge', evs: { hp: 252 }, moves: ['Knock Off', 'Swords Dance'] }],
  ],
  lead: ['team 12', 'team 12'], choices: [['move 1, move 1', 'move 1, move 1 2'], ['move 1, move 1', 'move 1, move 2']],
  guess: sets => {
    sets[0][0].ability = 'Friend Guard';
    sets[0][1].evs = { hp: 252 };
    sets[0][1].item = sets[1][1].item = '';
  },
}));
