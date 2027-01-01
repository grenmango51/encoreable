// A hit can be cut to nothing before its random factor, here by the level of its user, a second
// target and rain, and Showdown then makes it one. It threw that die all the same, and the hits
// around it have to add up with it.
export const battles = [3, 4, 12, 24].map(n => ({
  formatid: 'gen9doublesou', known: true,
  teams: [
    [{ species: 'Torkoal', ability: 'White Smoke', level: 1, moves: ['Eruption', 'Protect'] }, { species: 'Pelipper', ability: 'Drizzle', moves: ['Gust', 'Roost'] }],
    [{ species: 'Latios', ability: 'Levitate', moves: ['Reflect'], evs: { hp: 4 } }, { species: 'Latias', ability: 'Levitate', moves: ['Reflect'] }],
  ],
  lead: ['team 12', 'team 12'], choices: Array(8).fill(['move 1, move 1 1', 'move 1, move 1']), seed: `${n},5,6,7`, most: 4,
}));
