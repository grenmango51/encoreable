// A guessed Big Root can fit the first heal at a low donor maximum.
// To give the next recipient enough HP, refit both hits without the item.
export const battles = [{
  formatid: 'gen9nationaldex', channel: 0, seed: '1,2,3,4', maxTrials: 14,
  teams: [
    [{species: 'Ferrothorn', item: '', ability: 'Iron Barbs', nature: 'Careful', evs: {def: 252, spd: 252}, moves: ['Leech Seed']},
      {species: 'Pelipper', item: '', ability: 'Drizzle', nature: 'Bold', evs: {hp: 252, def: 252}, moves: ['Roost']},
      {species: 'Swampert', item: 'Swampertite', ability: 'Torrent', nature: 'Adamant', evs: {atk: 252, spe: 252}, moves: ['Liquidation']}],
    [{species: 'Sylveon', item: '', ability: 'Pixilate', nature: 'Modest', evs: {hp: 252, spa: 252}, moves: ['Mystical Fire', 'Moonblast']}],
  ],
  lead: ['team 123', 'team 1'], choices: [['move 1', 'move 1'], ['switch 2', 'move 2']],
  guess: ([[first], [donor]]) => {
    first.item = 'Big Root';
    donor.ivs = { hp: 0 };
  },
}];
