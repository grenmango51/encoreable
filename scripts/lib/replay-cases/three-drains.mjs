import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // One hit drains Slaking, then everything left on the other two.
  // A different maximum on Bellibolt changes all three recoveries.
  const game = played('gen9doublesou', [
    [{ species: 'Slaking', ability: 'Truant', nature: 'Adamant', item: 'Choice Band',
      moves: ['Earthquake'], evs: { hp: 252, atk: 252 } },
    { species: 'Bellibolt', ability: 'Electromorphosis', item: 'Focus Sash', nature: 'Modest',
      teraType: 'Electric', moves: ['Parabolic Charge'], evs: { hp: 232, spa: 252 } }],
    [{ species: 'Blastoise', ability: 'Torrent', nature: 'Timid',
      moves: ['Tail Whip'], evs: { hp: 252, spe: 252 } },
    { species: 'Golduck', ability: 'Cloud Nine', nature: 'Timid',
      moves: ['Amnesia'], evs: { hp: 252, spe: 252 } }],
  ], ['team 12', 'team 12'], [['move 1, move 1 terastallize', 'move 1, move 1']], 0, '1,2,3,2');
  for (const set of game.sets.flat()) set.level = 100;
  const { built, work } = await searchReplay({ ...game, known: [false, false], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(work.rebuilds <= 2, String(work.rebuilds));
};
