// The log prints both maxima. Jirachi's Leftovers go before Celebi's on some turns and after them on others, so the two
// are as fast as each other: the points its Speed lacks come out of another stat, not out of the HP it is seen to have.
const zero = { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };
const battle = (jirachi, celebi, guessed, seed) => ({
  formatid: 'gen3ou',
  teams: [
    [{ species: 'Jirachi', ability: 'Serene Grace', item: 'Leftovers', evs: { hp: 252, spe: 56, ...jirachi }, moves: ['Calm Mind', 'Psychic', 'Thunderbolt'] }],
    [{ species: 'Celebi', ability: 'Natural Cure', item: 'Leftovers', evs: { hp: 252, spe: 56, ...celebi }, moves: ['Calm Mind', 'Psychic', 'Giga Drain'] }],
  ],
  lead: ['move 1', 'move 1'],
  choices: [['move 2', 'move 2'], ['move 3', 'move 3'], ['move 3', 'move 2'], ['move 2', 'move 3'], ['move 1', 'move 1'], ['move 3', 'move 3']],
  channel: -1,
  guess: ([[set]]) => { set.evs = { ...zero, hp: 252, spe: 4, ...guessed }; },
  seed,
  most: 40,
});
export const battles = [battle({ spa: 200 }, { def: 200 }, { spa: 252 }, '8,2,3,4'), battle({ def: 200 }, { spa: 200 }, { def: 252 }, '1,2,3,4')];
