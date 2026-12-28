import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The leads announce the weather, the next pair move, then one
  // from each pair heals. Paying for Speed with the defender's HP
  // or Defence undoes the hit. Both leads can slow down instead.
  const team = (spe, iv, item) => [
    { species: 'Tyranitar', nature: 'Jolly', ivs: { spe: iv }, gender: 'M', ability: 'Sand Stream',
      item: 'Leftovers', moves: ['Substitute'], evs: { hp: 252, spe } },
    { species: 'Skarmory', nature: 'Impish', ivs: { atk: 0 }, gender: 'M', ability: 'Keen Eye',
      item, moves: ['Spikes', 'Drill Peck', 'Substitute'], evs: { hp: 252, def: 252, spe: iv ? 4 : 0 } },
  ];
  const game = played('gen3ou', [team(4, 0, 'Leftovers'), team(12, 21, 'Choice Band')],
    ['switch 2', 'switch 2'], [['move 1', 'move 2'], ['move 3', 'switch 2']], -1, '1,2,3,1');
  for (const set of game.sets.flat()) set.level = 100;
  const start = await searchReplay({ ...game, known: [false, false] }, null, { opening: 1 });
  const { built, work } = start.more ? await start.more(() => true) : start;
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(work.rebuilds <= 32, String(work.rebuilds));
};
