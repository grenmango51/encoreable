// The two recoveries put Archaludon ahead of the first lead. Its own
// partner acted even earlier and could not have started the terrain.
export const battles = ({ spare, bench }) => [{
  formatid: 'gen9championsvgc2026regmd',
  teams: [
    [{ species: 'Rillaboom', ability: 'Grassy Surge', evs: { spe: 6 }, moves: ['Protect', 'Substitute'] }, spare, ...bench],
    [{ species: 'Rillaboom', ability: 'Overgrow', evs: { spe: 8 }, moves: ['Swords Dance', 'Protect'] },
      { species: 'Archaludon', ability: 'Stamina', item: 'Leftovers', evs: { hp: 20, spe: 7 }, moves: ['Substitute', 'Protect'] }, ...bench],
  ],
  lead: ['team 1234', 'team 1234'], channel: 0,
  choices: [['move 1, move 1', 'move 1, move 1'], ['move 2, move 1', 'move 2, move 2']],
  guess(sets) {
    sets[0][0].evs = { spe: 8 };
    sets[1][1].evs = { hp: 20, spe: 8 };
    sets[1][0].ability = 'Grassy Surge';
  },
  maxTrials: 24,
}];
