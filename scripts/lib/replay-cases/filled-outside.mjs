// What a Pokemon regains on its way out prints no line. It comes back full, which only some rolls of the hits before
// allow: in the trial the same heal fell a point short, and still says how much they can have taken.
export const battles = [[72, 41], [84, 47]].map(([atk, seed]) => ({
  formatid: 'gen9ou',
  known: true,
  teams: [
    [{ species: 'Garchomp', ability: 'Rough Skin', nature: 'Timid', evs: { atk }, moves: ['Bulldoze', 'Earthquake', 'Stone Edge', 'Swords Dance'] }],
    [
      { species: 'Amoonguss', ability: 'Regenerator', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Growth', 'Protect'] },
      { species: 'Skarmory', ability: 'Sturdy', moves: ['Roost'] },
    ],
  ],
  lead: ['team 1', 'team 12'],
  choices: [['move 1', 'move 1'], ['move 1', 'move 1'], ['move 4', 'switch 2'], ['move 4', 'switch 2'], ['move 4', 'move 1']],
  seed: `${seed},5,6,7`,
  maxTrials: 3,
}));
