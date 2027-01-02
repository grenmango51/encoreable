import assert from 'node:assert/strict';

// Metronome counts up from hit to hit, and an item can install such a condition as its holder comes in.
// A guess of another item has none, so what each hit would be with it has to be asked with its count.
export default async ({ played, readOff, searchReplay }) => {
  const real = played('gen9ou', [
    [{ species: 'Mamoswine', item: 'Metronome', ability: 'Thick Fat', moves: ['Earthquake', 'Ice Shard'] }],
    [{ species: 'Alomomola', ability: 'Regenerator', moves: ['Wish'], evs: { hp: 252, def: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1'], ['move 2', 'move 1']], 2);
  const { ability, moves, nature, evs } = real.sets[0][0];
  for (const item of ['', 'Leftovers', 'Life Orb']) {
    const hidden = readOff(real)[0];
    Object.assign(hidden[0], { ability, moves, nature, evs, item });
    const { built } = await searchReplay({ ...real, sets: [hidden, real.sets[1]], known: [false, true], maxTrials: 35 });
    assert(built.report.complete, `${item}: ${JSON.stringify(built.report.diffs?.[0])}`);
  }
};
