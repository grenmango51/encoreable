// The guessed berry announces itself before its holder is asked whom it brings back. Without the berry the turn waits
// for that answer, which the trial never came to give. The replay shows it on the bench.
export const battles = [{
  formatid: 'gen9ou',
  teams: [
    [{ species: 'Garchomp', ability: 'Rough Skin', evs: { atk: 252, spe: 252 }, moves: ['Earthquake', 'Swords Dance'] }],
    [
      { species: 'Pawmot', ability: 'Iron Fist', evs: { hp: 252 }, moves: ['Revival Blessing', 'Protect'] },
      { species: 'Heatran', ability: 'Flash Fire', evs: { hp: 4 }, moves: ['Protect', 'Will-O-Wisp'] },
    ],
  ],
  lead: ['team 1', 'team 21'],
  choices: [['move 1', 'move 2'], ['', 'switch 2'], ['move 2', 'move 1'], ['', 'switch 2'], ['move 2', 'move 2']],
  guess: ([, theirs]) => { theirs.find(set => set.species === 'Pawmot').item = 'Leppa Berry'; },
  maxTrials: 4,
}];
