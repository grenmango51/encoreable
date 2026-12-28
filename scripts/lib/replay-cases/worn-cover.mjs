import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { coveredLines, fittingRolls, readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // The first drain prints the same HP on two spreads. The second
  // takes the rest of the Substitute and distinguishes the two.
  const play = (hp, own, spa, seed = 2) => played('gen9ou', [
    [{ species: 'Zamazenta', ability: 'Dauntless Shield', moves: ['Substitute', 'Iron Defense'], evs: { hp, spe: 252 } }],
    [{ species: 'Tropius', ability: 'Harvest', moves: ['Substitute', 'Giga Drain'], evs: { hp: own, spa, spe: 4 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2'], ['move 2', 'move 2']], 0, '1,2,3,' + seed);
  const read = async (...args) => {
    const game = play(...args);
    const slots = game.sets.map(([set], s) => ({ s, i: 0, side: 'p' + (s + 1), name: set.species }));
    const turns = splitTurns(battleLines(game.observed)), index = turns[3].findIndex(x => x.includes('[from] drain'));
    const { hits, lines } = await readHits({ built: game }, slots, turns, 0,
      { turn: 3, index, expected: turns[3][index], actual: turns[3][index] });
    const heal = x => x.turn === 3 && x.index === index;
    return { game, slots, turns, hit: hits.find(heal), healed: lines.find(heal).by };
  };
  const a = await read(60, 0, 0), b = await read(188, 60, 40);
  assert.deepEqual(a.turns.slice(0, 3), b.turns.slice(0, 3));
  assert.notDeepEqual(a.turns[3], b.turns[3]);
  const ratio = b.hit.given.value / a.hit.given.value;
  assert(!a.hit.exact.amounts(ratio).flat().includes(b.healed));
  assert(a.hit.exact.amounts(ratio, [], 1, b.hit.max).flat().includes(b.healed));

  // The earlier roll was hidden behind the same displayed heal.
  // It also chose how much was left to drain on the following turn.
  const before = await read(148, 172, 0, 6), after = await read(148, 172, 0, 3);
  assert.deepEqual(before.turns.slice(0, 3), after.turns.slice(0, 3));
  assert.notDeepEqual(before.turns[3], after.turns[3]);
  const packedTeams = before.game.sets.map(team => Teams.pack(team));
  const built = await reconstruct({ ...before.game, packedTeams });
  assert(built.report.complete);
  const { lines } = await readHits({ built }, before.slots, after.turns, 0, { turn: 3, index: after.turns[3].length });
  const rolls = fittingRolls(coveredLines(lines), built.dice);
  assert(rolls);
  assert.deepEqual(Object.values(rolls.turns), [2]);
  const pins = { ...built.pins, turns: { ...built.pins.turns, ...rolls.turns }, subs: { ...built.pins.subs, ...rolls.subs } };
  const again = await reconstruct({ ...after.game, packedTeams, pins,
    fixedReadings: true, stopAtMismatch: true, maxBacktracks: 0, maxDieBacktracks: 0 });
  assert(again.report.complete);
  assert.deepEqual(again.pins.subs, pins.subs);
};
