import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // On the third spread attack, both targets have already shown
  // two matching HP bars. A different roll on each target lets the
  // same spreads explain all six bars.
  const play = spa => played('gen9doublesou', [
    [{ species: 'Cryogonal', ability: 'Levitate', nature: 'Timid', moves: ['Icy Wind'], evs: { hp: 252 - spa, spa, spe: 252 } },
      { species: 'Snorlax', ability: 'Thick Fat', nature: 'Adamant', moves: ['Amnesia'], evs: { hp: 252, atk: 252 } }],
    [{ species: 'Incineroar', ability: 'Intimidate', nature: 'Careful', moves: ['Swords Dance'], evs: { hp: 252, spd: 252 } },
      { species: 'Maushold-Four', ability: 'Technician', nature: 'Jolly', moves: ['Follow Me', 'Population Bomb'],
        evs: { hp: 240, spe: 252 } }],
  ], ['team 12', 'team 12'], Array(3).fill(['move 1, move 1', 'move 1, move 1']), 0, '1,2,3,9');
  const game = play(252);
  for (const set of game.sets.flat()) set.level = 100;
  const start = await searchReplay({ ...game, known: [true, false] }, null, { opening: 1 });
  assert.equal(start.built.report.diffs[0].turn, 3);
  const { built, work } = await start.more(() => true);
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(work.rebuilds <= 3, String(work.rebuilds));

  // With the attacker hidden, a guessed item fits two turns but
  // boosts the third hit too far. Simply taking it away loses turn
  // two. The attacker needs a different investment as well.
  const again = play(64);
  for (const set of again.sets.flat()) set.level = 100;
  Object.assign(again.sets[0][0], { item: 'Metronome', boxes: { item: 'assumed' } });
  const held = await searchReplay({ ...again, known: [false, true] }, null, { opening: 1 });
  assert.equal(held.built.report.diffs[0].turn, 3);
  const solved = await held.more(() => true);
  assert(solved.built.report.complete, JSON.stringify(solved.built.report.diffs[0]));
  assert(solved.work.rebuilds <= 4, String(solved.work.rebuilds));
};
