// What a Pokemon recovers, or has left when two share their HP, goes by its
// maximum. A guess with another maximum or defence keeps every hit before it
// and prints that one line otherwise: the spread and the earlier rolls have to
// move together.
const hp = (s, i, value, evs = {}) => sets => { sets[s][i].evs = { ...sets[s][i].evs, hp: value, ...evs }; };
const rest = ['move 1', 'move 2'], boost = ['move 2', 'move 2'];

export const battles = [{
  // One hit and then healing and poison for fifteen turns.
  formatid: 'gen9nationaldex', lead: ['team 1', 'team 1'], seed: '1,2,3,5', maxTrials: 8,
  choices: [['move 1', 'move 1'], ...Array(6).fill([boost, rest]).flat(), boost, boost, boost],
  teams: [
    [{ species: 'Reuniclus', ability: 'Regenerator', moves: ['Recover', 'Calm Mind'], item: 'Leftovers', evs: { hp: 188, def: 4 } }],
    [{ species: 'Amoonguss', ability: 'Regenerator', moves: ['Sludge Bomb', 'Growth'] }],
  ],
  guess: hp(0, 0, 220),
}, {
  // The hit prints 49% for both maxima, and the heal is of another size.
  formatid: 'gen9doublesou', lead: ['team 12', 'team 12'], maxTrials: 8,
  choices: [['move 1, move 1', 'move 1, move 1'], ['move 1, move 1', 'move 1, move 1'], ['move 2, move 1', 'move 2 2, move 1']],
  teams: [
    [{ species: 'Hatterene', ability: 'Magic Bounce', moves: ['Calm Mind', 'Life Dew'], evs: { hp: 252, def: 4 } },
      { species: 'Sinistcha', ability: 'Heatproof', moves: ['Calm Mind'], evs: { hp: 12, def: 4 } }],
    [{ species: 'Arcanine', ability: 'Flash Fire', moves: ['Agility', 'Flare Blitz'], evs: { hp: 252, def: 4 } },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'], evs: { hp: 252, def: 4 } }],
  ],
  guess: hp(0, 1, 0),
}, {
  // Two spread attacks, then a berry.
  formatid: 'gen9doublesou', lead: ['team 12', 'team 12'], seed: '1,2,3,4', channel: 1, maxTrials: 8,
  choices: [['move 1, move 1', 'move 1, move 1']],
  teams: [
    [{ species: 'Magnezone', ability: 'Magnet Pull', item: 'Air Balloon', nature: 'Timid', moves: ['Electroweb'],
      evs: { hp: 7, atk: 59, def: 102, spa: 53, spd: 71, spe: 17 } },
    { species: 'Gouging Fire', ability: 'Protosynthesis', item: 'Life Orb', nature: 'Bold', moves: ['Breaking Swipe'],
      evs: { hp: 96, atk: 48, def: 73, spa: 49, spd: 30, spe: 96 } }],
    [{ species: 'Araquanid', ability: 'Water Absorb', item: 'Sitrus Berry', nature: 'Hasty', gender: 'F', moves: ['Sticky Web'],
      evs: { hp: 25, atk: 4, def: 61, spa: 4, spd: 14, spe: 48 } },
    { species: 'Blissey', ability: 'Natural Cure', nature: 'Bold', moves: ['Calm Mind'], evs: { hp: 252, def: 252, spe: 4 } }],
  ],
  guess: hp(1, 0, 169),
}, {
  // Three hits around damage on entry and a teammate's Wish.
  formatid: 'gen3ou', lead: [], seed: '1,2,3,4', maxTrials: 8,
  choices: [['move 1', 'move 1'], ['move 1', 'move 2'], ['move 1', 'move 1'], ['switch 2', 'move 2'], ['move 1', 'move 2'], ['switch 2', 'move 1']],
  teams: [
    [{ species: 'Snorlax', ability: 'Thick Fat', nature: 'Serious', evs: { hp: 80, def: 212 }, moves: ['Amnesia'] },
      { species: 'Vaporeon', ability: 'Water Absorb', nature: 'Bold', evs: { hp: 204, def: 252 }, moves: ['Wish'] }],
    [{ species: 'Skarmory', ability: 'Keen Eye', nature: 'Adamant', evs: { hp: 252, atk: 252, spe: 4 }, moves: ['Drill Peck', 'Spikes'] }],
  ],
  guess: hp(0, 0, 192, { def: 252 }),
}, {
  // A hit right after a Pain Split.
  formatid: 'gen3ou', lead: [], seed: '1,2,3,4', maxTrials: 8,
  choices: [['move 1', 'move 1']],
  teams: [
    [{ species: 'Weezing', ability: 'Levitate', nature: 'Serious', evs: { hp: 248, def: 48 }, moves: ['Pain Split'] }],
    [{ species: 'Marowak', ability: 'Rock Head', item: 'Thick Club', nature: 'Serious', evs: { atk: 132, spa: 132 }, moves: ['Rock Slide'] }],
  ],
  guess: hp(0, 0, 248, { def: 252 }),
}];
