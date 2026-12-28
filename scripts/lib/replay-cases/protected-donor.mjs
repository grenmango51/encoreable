// The Cloak spares Iron Boulder a burn. It moves first, but Delphox takes the other item.
export const battles = [{
  formatid: 'gen9doublesou', maxTrials: 9,
  teams: [
    [{ species: 'Delphox', item: '', ability: 'Magician', nature: 'Quiet', evs: { hp: 252 }, moves: ['Burning Jealousy'], ivs: { spe: 0 } },
      { species: 'Indeedee-F', item: 'Psychic Seed', ability: 'Psychic Surge', nature: 'Serious', evs: { hp: 252 }, moves: ['Calm Mind'] }],
    [{ species: 'Iron Boulder', item: 'Covert Cloak', ability: 'Quark Drive', nature: 'Jolly', evs: { spe: 188 }, moves: ['Swords Dance'] },
      { species: 'Iron Valiant', item: 'Clear Amulet', ability: 'Quark Drive', nature: 'Jolly', evs: { spe: 252 }, moves: ['Reflect'] }],
  ],
  lead: ['team 12', 'team 12'], choices: [['move 1, move 1', 'move 1, move 1']],
  guess: sets => {
    sets[1][0].item = '';
    sets[1][0].evs = { spe: 252 };
  },
}];
