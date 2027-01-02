import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fitHits, readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';
import { trainingFor } from '../replay-teams.mjs';

const { Battle } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played, parting, searchReplay }) => {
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
    return { game, turns, ...await readHits({ built: game }, slots, turns, 0, { turn, index }) };
  };
  const a = await read(60, 0, 0), b = await read(188, 60, 40);
  assert.deepEqual(a.turns.slice(0, 3), b.turns.slice(0, 3));
  assert.notDeepEqual(a.turns[3], b.turns[3]);
  const { formatid } = a.game, model = new Battle({ formatid }), training = trainingFor(formatid);
  for (const set of [a, b].flatMap(({ game }) => game.sets.flat())) set.level = 100;
  const unfit = ({ hits, chains }, sets) => fitHits(model, hits, sets, { training, fixed: () => true, chains, steps: 0 }).unfit;
  const at = [a, b].map(read => [a, b].map(({ game }) => unfit(read, game.sets)));
  model.destroy();
  assert.deepEqual([at[0][0], at[1][1]], [0, 0], JSON.stringify(at));
  assert(at[0][1] && at[1][0], JSON.stringify(at));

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
    const start = await parting({ ...game, known: [false, true] });
    assert(start.expected.includes('[from] Recoil'));
    const { built, work } = await searchReplay({ ...game, known: [false, true] });
    assert(built.report.complete && work.rebuilds <= 3, JSON.stringify(built.report.diffs[0]));
  }
};
