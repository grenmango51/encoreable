import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // At a different maximum, the first or second small hit costs a
  // point of displayed HP. The reverse also happens, when only
  // the trial stays on the same display.
  for (const [format, seed, hp, spd, spa, firstDrops = false] of [
    ['gen9ou', 4143, 180, 172, 204],
    ['gen9nationaldex', 4113, 156, 132, 228, true],
    ['gen3ou', 4182, 160, 96, 96],
  ]) {
    const first = ['move 1', 'move 1'], preview = format !== 'gen3ou';
    const game = played(format, [
      [{ species: 'Raichu', ability: 'Static', moves: ['Thunderbolt'], evs: { hp: 4, spa } },
       { species: 'Pikachu', ability: 'Static', moves: ['Thunder Shock'], level: 5, evs: { hp: 4 } }],
      [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Rain Dance'], evs: { hp, spd, def: 4 } }],
    ], preview ? ['team 12', 'team 1'] : first,
    [...preview ? [first] : [], ['switch 2', 'move 1'], first, first], 0, '1,2,3,' + seed);
    const hits = game.observed.filter(line => line.startsWith('|-damage|p2a: Blissey|'));
    assert.equal(hits.length, 3);
    assert.equal(hits[0] !== hits[1], firstDrops);
    assert.equal(hits[1], hits[2]);
    game.sets[1][0].evs = { hp: 252, spd: 4 };
    const { built } = await searchReplay({ ...game, known: [true, false], maxTrials: 10 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
