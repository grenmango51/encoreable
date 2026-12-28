// A lower priority lets Yanma act first but also puts Roaring Moon behind its partner.
export const battles = [{
  formatid: 'gen9doublesou', maxTrials: 9,
  teams: [
    [{ species: 'Roaring Moon', item: 'Booster Energy', ability: 'Protosynthesis', nature: 'Serious', evs: { spe: 100 }, moves: ['Tailwind', 'Knock Off', 'Protect'] },
      { species: 'Iron Hands', item: '', ability: 'Quark Drive', nature: 'Serious', evs: { hp: 252 }, moves: ['Swords Dance'] }],
    [{ species: 'Yanma', item: 'Choice Scarf', ability: 'Compound Eyes', nature: 'Timid', evs: { spe: 252 }, moves: ['Hypnosis'] },
      { species: 'Incineroar', item: '', ability: 'Intimidate', nature: 'Brave', evs: { hp: 252 }, ivs: { spe: 0 }, moves: ['Swords Dance'] }],
  ],
  lead: ['team 12', 'team 12'], choices: [['move 1, move 1', 'move 1 1, move 1']],
  guess: sets => {
    sets[0][1].item = '';
    sets[0][0].nature = 'Jolly';
    sets[0][0].evs = { spe: 252, atk: 252 };
    sets[1][0].item = '';
    sets[1][1].ivs = { spe: 0 };
  },
}];
