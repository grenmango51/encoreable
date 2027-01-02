// A Mew with a move of the first games may have one IV below the highest and no more. Its guess is both too fast and
// too strong: a nature that lowers one and an IV that lowers the other are legal, an IV for each is not.
export const battles = [{
  formatid: 'gen9nationaldex',
  teams: [
    [{ species: 'Mew', ability: 'Synchronize', item: 'Leftovers', nature: 'Sassy', ivs: { spa: 0 }, evs: { hp: 252, spd: 252 }, moves: ['Psychic', 'Detect', 'Helping Hand', 'Nasty Plot'] }],
    [{ species: 'Toxapex', ability: 'Limber', item: 'Leftovers', nature: 'Jolly', evs: { hp: 252, spe: 252 }, moves: ['Chilling Water', 'Recover', 'Haze', 'Toxic'] },
      { species: 'Blissey', ability: 'Natural Cure', item: 'Leftovers', nature: 'Jolly', evs: { hp: 252, spe: 252 }, moves: ['Seismic Toss', 'Soft-Boiled', 'Toxic', 'Protect'] }],
  ],
  lead: ['team 1', 'team 12'],
  choices: [['move 1', 'move 1'], ['move 1', 'move 1'], ['move 1', 'switch 2'], ['move 1', 'move 1'], ['move 1', 'move 1']],
  guess: sets => { Object.assign(sets[0][0], { nature: 'Serious', evs: { hp: 252, spa: 0, spd: 252 }, ivs: undefined }); },
  maxTrials: 4,
}];
