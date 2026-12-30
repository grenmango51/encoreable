import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A guessed item makes the knockout easy, then shows when it is
  // removed. Without an item the defender has to be more fragile.
  const game = played('gen9ou@@@+pokemon:roaringmoon', [
    [{ species: 'Roaring Moon', ability: 'Protosynthesis', item: 'Booster Energy', nature: 'Jolly',
      evs: { atk: 252, spe: 252 }, moves: ['Knock Off'] }],
    [{ species: 'Hoopa-Unbound', ability: 'Magician', nature: 'Hasty',
      evs: { spe: 252 }, ivs: { def: 0, hp: 0 }, moves: ['Hyperspace Fury'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  assert(game.observed.includes('|-damage|p2a: Hoopa|0 fnt'));
  const { built } = await searchReplay({ ...game, sets: readOff(game), known: [false, false], maxTrials: 6 });
  assert(built.report.complete);
};
