import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fitHits, readHits, rollsFor } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';
import { trainingFor } from '../replay-teams.mjs';

const { Battle, Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // The recoil on the knockout distinguishes two HP values the earlier
  // recoil could have left. Its roll also has to fit the hit it came from.
  const play = hp => played('gen9ou', [
    [{ species: 'Staraptor', ability: 'Intimidate', moves: ['Agility', 'Brave Bird'], evs: { hp: 8, atk: 252 } }],
    [{ species: 'Basculegion', ability: 'Mold Breaker', moves: ['Liquidation', 'Wave Crash'], evs: { hp, atk: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0, '1,2,3,1');
  const before = play(24), game = play(16), { formatid, sets } = before;
  const replay = (game, sets, pins) => reconstruct({ ...game, packedTeams: sets.map(team => Teams.pack(team)), pins });
  const built = await replay(before, sets);
  assert(built.report.complete);
  const [was, turns] = [before, game].map(x => splitTurns(battleLines(x.observed)));
  const index = turns[2].findLastIndex(x => x.includes('[from] Recoil'));
  assert.deepEqual(was[2].slice(0, index), turns[2].slice(0, index));
  const diff = { turn: 2, index, expected: turns[2][index], actual: was[2][index] };
  assert.notEqual(diff.expected, diff.actual);
  const slots = sets.map(([{ name }], s) => ({ s, i: 0, side: 'p' + (s + 1), name }));
  const read = await readHits({ built }, slots, turns, 0, diff);
  const model = new Battle({ formatid }), training = trainingFor(formatid);
  for (const [set] of sets) set.level = 100;
  try {
    const fit = steps => fitHits(model, read.hits, sets, { training, fixed: () => false, health: true, near: true, chains: read.chains, steps });
    assert(fit(0).unfit);
    const fitted = structuredClone(sets);
    for (const { slot, patch } of fit(1800)) Object.assign(fitted[slot.s][slot.i], patch);
    const rolls = rollsFor(model, read, built.dice, fitted, sets, training);
    const { pins } = built;
    const subs = { ...pins.subs, ...rolls?.subs };
    const after = await replay(game, fitted, { ...pins, turns: { ...pins.turns, ...rolls?.turns }, subs });
    assert(after.report.complete);
    assert.deepEqual(after.pins.subs, subs);
  } finally { model.destroy(); }
};
