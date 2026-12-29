import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // On the third spread attack, both targets have already shown
  // two matching HP bars. A different roll on each target lets the
  // same spreads explain all six bars.
  const game = played('gen9doublesou', [
    [{ species: 'Cryogonal', ability: 'Levitate', nature: 'Timid', moves: ['Icy Wind'], evs: { spa: 252, spe: 252 } },
      { species: 'Snorlax', ability: 'Thick Fat', nature: 'Adamant', moves: ['Amnesia'], evs: { hp: 252, atk: 252 } }],
    [{ species: 'Incineroar', ability: 'Intimidate', nature: 'Careful', moves: ['Swords Dance'], evs: { hp: 252, spd: 252 } },
      { species: 'Maushold-Four', ability: 'Technician', nature: 'Jolly', moves: ['Follow Me', 'Population Bomb'],
        evs: { hp: 240, spe: 252 } }],
  ], ['team 12', 'team 12'], Array(3).fill(['move 1, move 1', 'move 1, move 1']), 0, '1,2,3,9');
  for (const set of game.sets.flat()) set.level = 100;
  const start = await searchReplay({ ...game, known: [true, false] }, null, { opening: 1 });
  assert.equal(start.built.report.diffs[0].turn, 3);
  const { built, work } = await start.more(() => true);
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(work.rebuilds <= 3, String(work.rebuilds));
};
