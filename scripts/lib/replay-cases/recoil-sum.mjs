import assert from 'node:assert/strict';

// A recoil goes by all that a move dealt. Off two hits neither roll says what it was, and the two
// together took what lies between the HP before the first and after the second.
export default async ({ played, searchReplay, bench, spare }) => {
  for (const seed of [2, 7, 12]) {
    const game = played('gen9championsou', [
      [{ species: 'Kangaskhan', item: 'Kangaskhanite', ability: 'Inner Focus', evs: { hp: 32, atk: 20 }, moves: ['Double-Edge'] }, spare, ...bench],
      [{ species: 'Snorlax', ability: 'Thick Fat', evs: { hp: 20, def: 11 }, moves: ['Curse'] }, spare, ...bench],
    ], ['team 123456', 'team 123456'], [['move 1 mega', 'move 1']], 1, `1,2,3,${seed}`);
    assert(game.observed.includes('|-hitcount|p2a: Snorlax|2') && game.observed.some(line => line.endsWith('|[from] Recoil')));
    const sets = structuredClone(game.sets);
    for (const set of sets[1]) set.evs = { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0 };
    const { built, work } = await searchReplay({ ...game, sets, known: [true, false], maxTrials: 3 });
    assert(built.report.complete, JSON.stringify([seed, built.report.diffs[0], work]));
  }
};
