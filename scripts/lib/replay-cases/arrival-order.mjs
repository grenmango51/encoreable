export const battles = ({ bench, spare }) => {
  // It is already raining. If Pelipper's ability runs first it says
  // nothing, so the trial matches through the start of snow.
  const lead = { species: 'Glimmora', ability: 'Toxic Debris', moves: ['Memento'], evs: { hp: 30 } };
  const last = [bench[1], bench[2], spare];
  return [{
    formatid: 'gen9championsvgc2026regmd',
    teams: [
      [lead, { species: 'Politoed', ability: 'Drizzle', evs: { hp: 30 }, moves: ['Rain Dance'] },
        { species: 'Pelipper', ability: 'Drizzle', nature: 'Timid', evs: { hp: 8 }, moves: ['Protect'] }, ...last],
      [{ ...lead, evs: { spe: 12 } }, { ...bench[0], moves: ['Growth'] },
        { species: 'Ninetales-Alola', ability: 'Snow Warning', nature: 'Quiet', evs: { spe: 32 }, moves: ['Protect'] }, ...last],
    ],
    lead: ['team 1234', 'team 1234'],
    choices: [['move 1 +2, move 1', 'move 1 +2, move 1'], ['switch 3, pass', 'switch 3, pass']],
    guess(sets) {
      sets[0][2].evs = { spe: 32 };
      sets[1][2].evs = { hp: 1 };
    },
    most: 10,
  }];
};
