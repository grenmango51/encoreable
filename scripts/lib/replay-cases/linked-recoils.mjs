import assert from 'node:assert/strict';
import { clearCensus, takeCensus } from '../inference/census.mjs';

export default async ({ played, searchReplay }) => {
  const check = async (game, most) => {
    clearCensus();
    const start = await searchReplay({ ...game, known: [false, false] }, null, { opening: 1 });
    const first = start.built.report.diffs[0].expected;
    assert(first.includes('p2a:') && first.includes('[from] Recoil'));
    const { built, work } = await start.more(() => true);
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
    assert(work.rebuilds <= most, String(work.rebuilds));
    assert.equal(takeCensus().counts['hit fit annealing steps'] || 0, 0);
  };
  // The target's damage fits until recoil distinguishes either two
  // nearby maxima or, with both maxima correct, two attack spreads.
  // The last start is repaired by changing both. Its Attack has
  // zero EVs, but the IV has room to fall.
  for (const [hp, atk, both] of [[204, 0], [252, 16], [240, 0, true]]) {
    const game = played('gen3ou', [
      [{ species: 'Skarmory', ability: 'Keen Eye', item: 'Leftovers', nature: 'Impish', moves: ['Spikes'], evs: { hp: 252, def: 252 } }],
      [{ species: 'Jirachi', ability: 'Serene Grace', nature: 'Bold', moves: ['Double-Edge', 'Cosmic Power'], evs: { hp, atk, def: 180 }, ivs: both ? { atk: 0 } : undefined }],
    ], ['move 1', 'move 2'], [...Array.from({ length: 14 }, () => ['move 1', 'move 2']),
      ...Array.from({ length: both ? 9 : 6 }, () => ['move 1', 'move 1'])], 0, both ? '1,2,3,4' : '1,2,3,3');
    for (const set of game.sets.flat()) set.level = 100;
    Object.assign(game.sets[1][0].evs, { hp: 252, atk: 0 });
    if (both) Object.assign(game.sets[1][0].ivs, { hp: 27, atk: 24 });
    await check(game, both ? 5 : 3);
  }

  // The next recoil depends on the opponent's preceding hit. The
  // opponent has spent its EVs, but can change the hit with an IV.
  const game = played('gen3ou', [19, 31].map(atk => [
    { species: 'Jirachi', ability: 'Serene Grace', nature: 'Bold', moves: ['Double-Edge', 'Calm Mind'],
      ivs: { atk }, evs: { hp: 252, def: 252, spe: 4 } },
  ]), ['move 2', 'move 2'], [...Array.from({ length: 14 }, () => ['move 2', 'move 2']),
    ...Array.from({ length: 7 }, () => ['move 1', 'move 1'])], 0, '1,2,3,9');
  for (const set of game.sets.flat()) set.level = 100;
  game.sets[0][0].ivs.atk = 31;
  await check(game, 4);

  // The guessed nature already has the lowest Attack IV. Lowering
  // Attack further by nature needs a different IV to preserve Speed.
  const slow = played('gen3ou', [
    [{ species: 'Swampert', gender: 'M', ability: 'Torrent', nature: 'Bold', moves: ['Rest'],
      evs: { hp: 248, def: 216, spd: 44 }, ivs: { atk: 8, spe: 15 } }],
    [{ species: 'Jirachi', ability: 'Serene Grace', nature: 'Bold', moves: ['Rest'],
      evs: { hp: 252, def: 252, spe: 4 } }],
  ], ['move 1', 'move 1'], Array(22).fill(['move 1', 'move 1']), 0, '1,2,3,2');
  for (const set of slow.sets.flat()) set.level = 100;
  Object.assign(slow.sets[0][0], { nature: '', ivs: { atk: 0 } });
  await check({ ...slow, battleDate: '2026-12-07' }, 4);

  // The target has healed to full. Fitting the next hit with a
  // different defence needs another first roll for the same recoil.
  const healed = played('gen3ou', [
    [{ species: 'Skarmory', ability: 'Keen Eye', item: 'Leftovers', moves: ['Spikes'],
      nature: 'Impish', evs: { hp: 252, def: 156 } }],
    [{ species: 'Jirachi', ability: 'Serene Grace', nature: 'Adamant', moves: ['Double-Edge', 'Calm Mind'],
      evs: { hp: 252, atk: 252 } }],
  ], ['move 1', 'move 1'], [...Array(15).fill(['move 1', 'move 2']), ['move 1', 'move 1']], 0, '1,2,3,10');
  for (const set of healed.sets.flat()) set.level = 100;
  healed.sets[0][0].evs.def = 188;
  // The damage, recoil and first recovery can all agree. The
  // second recovery reveals that the hit left one HP too many.
  const later = played('gen3ou', [
    [{ species: 'Celebi', ability: 'Natural Cure', item: 'Leftovers', nature: 'Impish',
      moves: ['Calm Mind'], evs: { hp: 252, def: 104 } }],
    [healed.sets[1][0]],
  ], ['move 1', 'move 2'], [...Array(14).fill(['move 1', 'move 2']), ['move 1', 'move 1'],
    ['move 1', 'move 2'], ['move 1', 'move 2']], 0, '1,2,3,1');
  for (const set of later.sets.flat()) set.level = 100;
  later.sets[0][0].evs.def = 96;
  // With the attacker pinned and exact HP visible, only an intermediate
  // Defence preserves the earlier hit and recoil without a full fit.
  const exact = played('gen3ou', [
    [{ species: 'Espeon', gender: 'F', ability: 'Synchronize', item: 'Leftovers', nature: 'Impish',
      moves: ['Calm Mind'], evs: { hp: 252, def: 240 } }],
    [healed.sets[1][0]],
  ], ['move 1', 'move 1'], [...Array(15).fill(['move 1', 'move 2']), ['move 1', 'move 1']], -1, '1,2,3,1');
  for (const set of exact.sets.flat()) set.level = 100;
  exact.sets[0][0].evs.def = 252;
  exact.sets[1][0].boxes = {};
  exact.pin = { id: 'p2:0', evs: exact.sets[1][0].evs };
  // Lowering Attack for the final hit on Espeon also changes
  // Skarmory's hit before the switch. Both rolls must fit recoil.
  const switched = played('gen3ou', [
    [{ ...healed.sets[0][0], gender: 'F', evs: { hp: 252, def: 252 } }, exact.sets[0][0]],
    [{ ...healed.sets[1][0], evs: { hp: 252, atk: 244 } }],
  ], ['move 1', 'move 1'], [['switch 2', 'move 1'], ...Array(15).fill(['move 1', 'move 2']),
    ['move 1', 'move 1']], -1, '1,2,3,21');
  for (const set of switched.sets.flat()) set.level = 100;
  switched.sets[1][0].evs.atk = 252;
  switched.sets[0][1].boxes = {};
  switched.pin = { id: 'p1:1', evs: switched.sets[0][1].evs };
  // An unboosted hit and its recoil already agree. After the
  // recovery and boost, matching both hits takes an edit on each side.
  const boosted = played('gen3ou', [
    [{ species: 'Celebi', ability: 'Natural Cure', item: 'Leftovers', nature: 'Careful', moves: ['Calm Mind', 'Recover'] }],
    [{ species: 'Machamp', gender: 'M', ability: 'Guts', nature: 'Careful', ivs: { atk: 30 },
      moves: ['Double-Edge', 'Bulk Up', 'Scary Face'] }],
  ], ['move 1', 'move 3'], [...Array(13).fill(['move 1', 'move 3']), ['move 1', 'move 1'],
    ['move 2', 'move 2'], ['move 1', 'move 1']], -1, '1,792,24,24');
  for (const set of boosted.sets.flat()) set.level = 100;
  boosted.sets[0][0].ivs = { def: 30 };
  boosted.sets[1][0].ivs = { atk: 31 };
  for (const [game, line, limit, turn = 17] of [
    [boosted, /-damage\|p1a: Celebi\|243\/404/, 3],
    [healed, /-damage\|p1a: Skarmory/, 4], [later, /-heal\|p1a: Celebi\|87\/100/, 3],
    [exact, /-damage\|p1a: Espeon\|213\/334/, 3],
    [switched, /-damage\|p1a: Espeon\|217\/334/, 3, 18],
  ]) {
    clearCensus();
    const start = await searchReplay({ ...game, known: [false, false] }, null, { opening: 1 });
    assert.equal(start.built.report.diffs[0].turn, turn);
    assert.match(start.built.report.diffs[0].expected, line);
    const { built, work } = await start.more(() => true);
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
    assert(work.rebuilds <= limit, String(work.rebuilds));
    assert.equal(takeCensus().counts['hit fit annealing steps'] || 0, 0);
  }
};
