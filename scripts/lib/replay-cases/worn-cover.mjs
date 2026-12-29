import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { clearCensus, takeCensus } from '../inference/census.mjs';
import { trainingFor } from '../replay-teams.mjs';
import { fittingRolls, readHits, rollsFor } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';

const { Battle, Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played, searchReplay }) => {
  // The first drain prints the same HP on two spreads. The second
  // takes the rest of the Substitute and distinguishes the two.
  const play = (hp, own, spa, seed = '1,2,3,2', prior) => played('gen9ou', [
    [{ species: 'Zamazenta', ability: 'Dauntless Shield', moves: ['Substitute', 'Iron Defense'], evs: { hp, spe: 252 } }],
    [{ species: 'Tropius', gender: 'F', ability: 'Harvest', moves: ['Substitute', 'Giga Drain', 'Body Slam'], evs: { hp: own, spa, spe: 4 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ...prior.map(m => ['move 2', 'move ' + m]), ['move 2', 'move 2']], 0, seed);
  const history = (game, turn) => ({
    game, turn, turns: splitTurns(battleLines(game.observed)),
    slots: game.sets.map(([set], s) => ({ s, i: 0, side: 'p' + (s + 1), name: set.species })),
  });
  const read = async (hp, own, spa, seed, prior = [2]) => {
    const { game, slots, turns, turn } = history(play(hp, own, spa, seed, prior), 2 + prior.length);
    const index = turns[turn].findIndex(x => x.includes('[from] drain'));
    const { hits, lines } = await readHits({ built: game }, slots, turns, 0,
      { turn, index, expected: turns[turn][index], actual: turns[turn][index] });
    const heal = x => x.turn === turn && x.index === index;
    return { game, slots, turns, turn, hit: hits.find(heal), healed: lines.find(heal)?.by };
  };
  const a = await read(60, 0, 0), b = await read(188, 60, 40);
  assert.deepEqual(a.turns.slice(0, 3), b.turns.slice(0, 3));
  assert.notDeepEqual(a.turns[3], b.turns[3]);
  const ratio = b.hit.given.value / a.hit.given.value;
  assert(!a.hit.exact.amounts(ratio).flat().includes(b.healed));
  assert(a.hit.exact.amounts(ratio, [], 1, b.hit.max).flat().includes(b.healed));

  const refit = async (before, after, rolledBefore = true, resize = false) => {
    const { turn, slots, turns } = after;
    assert.deepEqual(before.turns.slice(0, turn), turns.slice(0, turn));
    assert.notDeepEqual(before.turns[turn], turns[turn]);
    let packedTeams = before.game.sets.map(team => Teams.pack(team));
    const built = await reconstruct({ ...before.game, packedTeams });
    assert(built.report.complete);
    const read = await readHits({ built }, slots, turns, 0, { turn, index: turns[turn].length });
    let rolls = fittingRolls(read.lines, built.dice);
    assert.deepEqual(fittingRolls(read.lines, built.dice), rolls);
    if (resize) {
      assert(!rolls);
      const share = read.hits.find(hit => hit.turn === turn && hit.exact?.of);
      assert(share && read.hits.some(hit => hit.key === share.exact.of && hit.exact?.amounts));
      const { formatid, sets } = after.game, model = new Battle({ formatid });
      for (const set of sets.flat()) set.level = 100;
      try {
        rolls = rollsFor(model, read, built.dice, sets, before.game.sets, trainingFor(formatid));
      } finally { model.destroy(); }
      packedTeams = sets.map(team => Teams.pack(team));
    }
    assert(rolls);
    assert(Object.values(rolls.turns).every(t => t >= 2 && (rolledBefore ? t < turn : t === turn)));
    const pins = { ...built.pins, turns: { ...built.pins.turns, ...rolls.turns }, subs: { ...built.pins.subs, ...rolls.subs } };
    const again = await reconstruct({ ...after.game, packedTeams, pins,
      fixedReadings: true, stopAtMismatch: true, maxBacktracks: 0, maxDieBacktracks: 0 });
    assert(again.report.complete);
    assert.deepEqual(again.pins.subs, pins.subs);
  };
  // The first drain changes the user's display before the cover
  // breaks. No earlier hit or other HP display can supply this roll.
  await refit(await read(148, 172, 0, '1,2,3,1', []), await read(148, 172, 0, '1,2,3,4', []), false);
  // The same hidden roll can be visible only through recoil.
  const recoil = (seed, turn = 2, hp = 4) => {
    const game = played('gen3ou', [
      [{ species: 'Skarmory', gender: 'M', ability: 'Keen Eye', nature: 'Impish', moves: ['Substitute', 'Spikes'], evs: { hp: 252, def: 252 } }],
      [{ species: 'Slowbro', gender: 'F', ability: 'Own Tempo', nature: 'Adamant', moves: ['Double-Edge', 'Growl'], evs: { hp, atk: 252 } }],
    ], ['move 1', 'move 2'], Array(turn - 1).fill(['move 2', 'move 1']), 0, seed);
    return history(game, turn);
  };
  await refit(recoil('1,2,3,1'), recoil('1,2,3,7'), false);
  // Both leave Slowbro at 93% when the Substitute breaks on turn
  // four. The next recoil needs another roll from before it broke.
  const from = recoil('1,2,3,10', 5, 100), to = recoil('1,2,3,5', 5, 100);
  from.game.seed = to.game.seed = '1,2,3,10';
  await refit(from, to);
  // A roll that breaks the Substitute can show the same recoil as
  // one that leaves it up. The new roll must reproduce both lines.
  const survives = (seed, hp = 252) => history(played('gen3ou', [
    [{ species: 'Umbreon', gender: 'M', ability: 'Synchronize', nature: 'Bold', moves: ['Substitute'], evs: { hp } }],
    [{ species: 'Slowbro', gender: 'F', ability: 'Own Tempo', nature: 'Adamant', moves: ['Double-Edge', 'Growl'], evs: { hp: 4, atk: 252 } }],
  ], ['move 1', 'move 2'], [['move 1', 'move 1']], 0, '1,2,3,' + seed), 2);
  const intact = survives(1), broken = survives(5);
  assert(intact.turns[2].some(l => l.includes('|Substitute|[damage]')));
  assert(broken.turns[2].some(l => l.startsWith('|-end|') && l.endsWith('|Substitute')));
  const loss = play => play.turns[2].find(l => l.includes('[from] Recoil'));
  assert.equal(loss(intact), loss(broken));
  await refit(survives(2), intact, false);
  // At the smaller maximum every roll reaching the required recoil
  // would break the Substitute. At the larger one the same roll fits.
  await refit(survives(12, 64), intact, false, true);
  // The first hit leaves the same 80% in both trials. The known
  // attacker's recoil distinguishes the exact HP after the first hit.
  const strike = played('gen3ou', [
    [{ species: 'Skarmory', gender: 'M', ability: 'Keen Eye', nature: 'Impish', moves: ['Substitute', 'Drill Peck'], evs: { hp: 252, atk: 32, def: 220 } }],
    [{ species: 'Slowbro', gender: 'F', ability: 'Own Tempo', nature: 'Adamant', moves: ['Double-Edge', 'Growl'], evs: { hp: 252, atk: 252 } }],
  ], ['move 1', 'move 2'], [...Array.from({ length: 14 }, () => ['move 1', 'move 2']), ['move 2', 'move 1']], 0, '1,2,3,1');
  // With no incoming hit it is the defence of the maker that
  // needs to change, even though no damage to it was printed.
  const fresh = played('gen3ou', [
    [{ species: 'Umbreon', gender: 'M', ability: 'Synchronize', nature: 'Bold', moves: ['Substitute', 'Tail Whip'], evs: { hp: 252, spd: 4 } }],
    [{ species: 'Slowbro', gender: 'F', ability: 'Own Tempo', nature: 'Adamant', moves: ['Double-Edge', 'Calm Mind'], evs: { hp: 4, atk: 252 } }],
  ], ['move 2', 'move 2'], [...Array.from({ length: 14 }, () => ['move 2', 'move 2']),
    ['move 1', 'move 2'], ['move 2', 'move 1']], 0, '1,2,3,4');
  for (const game of [strike, fresh]) {
    for (const set of game.sets.flat()) set.level = 100;
    Object.assign(game.sets[0][0].evs, { atk: 0, def: 252 });
    clearCensus();
    const start = await searchReplay({ ...game, known: [false, true] }, null, { opening: 1 });
    assert(start.built.report.diffs[0].expected.includes('[from] Recoil'));
    const { built, work } = await start.more(() => true);
    assert(built.report.complete && work.rebuilds <= 3, JSON.stringify(built.report.diffs[0]));
    assert.equal(takeCensus().counts['hit fit annealing steps'] || 0, 0);
  }

  // The earlier roll was hidden behind the same displayed heal.
  await refit(await read(148, 172, 0, '1,2,3,6'), await read(148, 172, 0, '1,2,3,3'));
  // Neither of two earlier hits showed any HP at all.
  await refit(await read(148, 172, 100, '1,2,3,4', [3, 3]), await read(148, 172, 100, '16,2,3,4', [3, 3]));
};
