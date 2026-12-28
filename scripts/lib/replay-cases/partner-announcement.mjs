import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // At the guessed Speed, Roaring Moon announces the wrong stat.
  // Lowering it exposes the partner's guessed item before that line.
  const game = played('gen9doublesou', [
    [{ species: 'Overqwil', ability: 'Intimidate', moves: ['Protect'] },
      { species: 'Slowbro', ability: 'Oblivious', moves: ['Amnesia'] }],
    [{ species: 'Roaring Moon', ability: 'Protosynthesis', item: 'Booster Energy', nature: 'Adamant', evs: { atk: 252 }, moves: ['Dragon Dance'] },
      { species: 'Iron Valiant', ability: 'Quark Drive', nature: 'Timid', evs: { spe: 252 }, moves: ['Swords Dance'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0);
  assert(game.observed.includes('|-start|p2a: Roaring Moon|protosynthesisatk'));
  const [, theirs] = readOff(game);
  Object.assign(theirs[0], { nature: '', evs: { atk: 252, spe: 252 } });
  Object.assign(theirs[1], { item: 'Booster Energy', nature: 'Timid', evs: { spe: 252 } });
  const { built } = await searchReplay({ ...game, battleDate: '2025-08-03', sets: [game.sets[0], theirs],
    known: [true, false], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
