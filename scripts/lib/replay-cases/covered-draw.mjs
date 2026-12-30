import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { coveredHistory, fittingRolls, readHits, rollsFor } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';
import { trainingFor } from '../replay-teams.mjs';

const { Battle, Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // A draw on the Substitute prints no amount. Only the next drain
  // tells us the original draw was wrong.
  const play = seed => played('gen9nationaldex', [
    [{ species: 'Suicune', ability: 'Pressure', moves: ['Substitute', 'Calm Mind'], evs: { hp: 252, spe: 252 }, nature: 'Timid' }],
    [{ species: 'Mew', ability: 'Synchronize', moves: ['Substitute', 'Psywave', 'Giga Drain'], evs: { spa: 252 }, nature: 'Modest' }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2'], ['move 2', 'move 3']], 0, seed);
  const seed = '1,2,3,3', game = play(seed), { formatid, sets } = game;
  const slots = sets.map(([set], s) => ({ s, i: 0, name: set.species, side: 'p' + (s + 1) }));
  const packedTeams = sets.map(team => Teams.pack(team));
  const built = await reconstruct({ ...game, packedTeams, seed });
  assert(built.report.complete);
  const prior = splitTurns(battleLines(game.observed)), model = new Battle({ formatid });
  try {
    for (const k of [5, 9, 11, 12]) {
      const other = play('1,2,3,' + k), turns = splitTurns(battleLines(other.observed));
      assert.deepEqual(turns.slice(0, 3), prior.slice(0, 3));
      const index = turns[3].findIndex(x => x.includes('[from] drain'));
      assert.notEqual(turns[3][index], prior[3][index]);
      const read = await readHits({ built }, slots, turns, 0, { turn: 3, index, expected: turns[3][index], actual: prior[3][index] });
      const lines = coveredHistory(read.lines, read.lines.at(-1).who);
      const rolls = fittingRolls(read.lines, built.dice);
      assert(rolls);
      const refused = new Set(Object.entries(rolls.subs).map(([i, value]) => i + ' ' + value));
      const retry = fittingRolls(read.lines, built.dice, refused);
      if (retry) assert.notDeepEqual(retry.subs, rolls.subs);
      assert.deepEqual(rollsFor(model, { lines, jointRolls: true }, built.dice, sets, sets, trainingFor(formatid)), rolls);
      const pins = { ...built.pins, subs: { ...built.pins.subs, ...rolls.subs } };
      const replay = await reconstruct({ ...other, packedTeams, seed, pins, maxBacktracks: 0, maxDieBacktracks: 0 });
      assert(replay.report.complete, JSON.stringify(replay.report.diffs[0]));
    }
  } finally { model.destroy(); }
};
