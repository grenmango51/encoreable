import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A nature that puts the two heals in order can accidentally
  // promote an unused attack over the announced Defence.
  const game = played('gen9doublesou', [
    [{ species: 'Sableye', ability: 'Prankster', item: 'Leftovers', evs: { spe: 164 }, moves: ['Substitute'] },
      { species: 'Torkoal', ability: 'Drought', moves: ['Protect'] }],
    [{ species: 'Great Tusk', ability: 'Protosynthesis', item: 'Leftovers', nature: 'Relaxed',
      evs: { hp: 4, atk: 63, def: 64 }, ivs: { spe: 0 }, moves: ['Substitute'] },
      { species: 'Slowbro', ability: 'Oblivious', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 1);
  const theirs = readOff(game)[1];
  Object.assign(theirs[0], { nature: '', evs: { hp: 4, atk: 63, def: 64, spe: 252 } });
  const { built } = await searchReplay({ ...game, sets: [game.sets[0], theirs], known: [true, false], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
