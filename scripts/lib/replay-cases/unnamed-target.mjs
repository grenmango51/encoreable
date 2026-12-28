// Spore failed against the passed Substitute. Overcoat would announce an immunity instead.
export const battles = [{
  formatid: 'gen9doublesou', maxTrials: 9,
  teams: [
    [{ species: 'Indeedee-F', item: 'Psychic Seed', ability: 'Psychic Surge', nature: 'Serious', evs: { hp: 252 }, moves: ['Imprison', 'Trick Room', 'Follow Me'] },
      { species: 'Cyclizar', item: '', ability: 'Regenerator', nature: 'Serious', evs: { hp: 252 }, moves: ['Shed Tail'] },
      { species: 'Kommo-o', item: 'Psychic Seed', ability: 'Soundproof', nature: 'Serious', evs: { hp: 252 }, moves: ['Clangorous Soul'] }],
    [{ species: 'Farigiraf', item: '', ability: 'Armor Tail', nature: 'Serious', evs: { hp: 252 }, moves: ['Trick Room', 'Nasty Plot'] },
      { species: 'Amoonguss', item: '', ability: 'Regenerator', nature: 'Serious', evs: { hp: 252 }, moves: ['Spore'] }],
  ],
  lead: ['team 123', 'team 12'], choices: [['move 1, move 1', 'move 1, move 1 2'], ['pass, switch 3', ''], ['move 3, move 1', 'move 2, move 1 1']],
  guess: sets => {
    sets[0][1].item = '';
    sets[0][2].ability = 'Overcoat';
  },
}];
