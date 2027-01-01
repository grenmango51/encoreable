import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay, bench }) => {
  // After copying the first attacker's exact HP, the target needs
  // a weaker second attacker even with its own spread fixed.
  const fixed = played('gen9ou', [
    [{ species: 'Whimsicott', gender: 'M', level: 6, ability: 'Prankster', moves: ['Endeavor'],
      ivs: { hp: 9 }, evs: { hp: 180, spe: 4 } },
    { species: 'Pachirisu', gender: 'M', ability: 'Volt Absorb', nature: 'Timid',
      moves: ['Quick Attack'], ivs: { atk: 5 }, evs: { spe: 252, atk: 12 } }],
    [{ species: 'Torkoal', gender: 'F', ability: 'Drought', nature: 'Bold',
      moves: ['Sunny Day'], evs: { hp: 12, def: 252, spe: 4 }, ivs: { atk: 0 } }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['switch 2', 'move 1'], ['move 1', 'move 1']], 0, '1,2,3,1564');
  const own = readOff(fixed)[0];
  own[0] = fixed.sets[0][0];
  own[1].ivs = { atk: 31 };
  const attack = await searchReplay({ ...fixed, sets: [own, fixed.sets[1]], known: [false, true] }, null, { opening: 6, pause: true });
  assert(attack.built.report.complete, JSON.stringify(attack.built.report.diffs[0]));

  // With the attackers known, try the far end of the maxima
  // consistent with the earlier copy before changing the defence.
  for (const [seed, level, hp, iv, atk, attackIV, bulkHP, def] of [
    [1624, 22, 132, 13, 60, 25, 60, 236], [1554, 11, 60, 3, 28, 23, 4, 84],
  ]) {
    const copied = played('gen3ou', [
      [{ species: 'Taillow', gender: 'M', level, ability: 'Guts', moves: ['Endeavor'],
        ivs: { hp: iv }, evs: { hp, spe: 4 } },
      { species: 'Pikachu', gender: 'M', ability: 'Static', nature: 'Timid',
        moves: ['Quick Attack'], ivs: { atk: attackIV }, evs: { spe: 252, atk } }],
      [{ species: 'Torkoal', gender: 'F', ability: 'White Smoke', nature: 'Bold',
        moves: ['Sunny Day'], evs: { hp: bulkHP, def, spe: 4 }, ivs: { atk: 0 } }],
    ], ['move 1', 'move 1'], [['switch 2', 'move 1'], ['move 1', 'move 1']], 0, '1,2,3,' + seed);
    const bulk = await searchReplay({ ...copied, sets: [copied.sets[0], readOff(copied)[1]], known: [true, false] }, null,
      { opening: 18, pause: true });
    assert(bulk.built.report.complete, JSON.stringify(bulk.built.report.diffs[0]));
  }

  // The next hit can be from the other lead on the very same turn.
  const duo = played('gen9championsvgc2026regmd', [
    [{ species: 'Whimsicott', gender: 'M', nature: 'Timid', ability: 'Prankster', moves: ['Endeavor'], evs: { hp: 16, spe: 30 } },
      { species: 'Slowbro', gender: 'M', nature: 'Modest', ability: 'Oblivious', moves: ['Psychic'], evs: { spa: 30, spe: 2 } }, ...bench],
    [{ species: 'Torkoal', gender: 'F', nature: 'Calm', ability: 'Drought', moves: ['Sunny Day'], evs: { hp: 30, spd: 16 } },
      { species: 'Scizor', gender: 'M', ability: 'Technician', moves: ['Protect'], evs: { hp: 25 } }, ...bench],
  ], ['team 1234', 'team 1234'], [['move 1 1, move 1 1', 'move 1, move 1']], 0, '1,2,3,22140');
  for (const set of duo.sets.flat()) set.level = 50;
  duo.sets[0][1].evs = { hp: 24, spa: 1 };
  const pair = await searchReplay({ ...duo, known: [false, true] }, null, { opening: 12, pause: true });
  assert(pair.built.report.complete, JSON.stringify(pair.built.report.diffs[0]));
};
