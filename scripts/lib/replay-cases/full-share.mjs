import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fitHits, readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';
import { trainingFor } from '../replay-teams.mjs';

const { Battle, Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played, bench, spare }) => {
  // At full HP the user's maximum alone can match both bars.
  const play = hp => played('gen9championsou', [
    [{ species: 'Whimsicott', ability: 'Prankster', nature: 'Timid', evs: { hp, spa: 31, spe: 32 }, moves: ['Endeavor'] }, ...bench, spare],
    [{ species: 'Incineroar', ability: 'Intimidate', nature: 'Careful', evs: { hp: 24, def: 12, spd: 20, spe: 2 }, moves: ['Swords Dance'] }, ...bench, spare],
  ], ['team 123456', 'team 123456'], [['move 1', 'move 1']], 0);
  const trial = play(2), game = play(0), { formatid, sets } = trial;
  const [was, turns] = [trial, game].map(x => splitTurns(battleLines(x.observed)));
  const index = turns[1].findIndex((line, i) => line !== was[1][i]);
  const diff = { turn: 1, index, expected: turns[1][index], actual: was[1][index] };
  assert.match(diff.expected, /^\|-damage\|/);
  const slots = sets.map(([{ name }], s) => ({ name, side: 'p' + (s + 1), s, i: 0 }));
  const read = await readHits({ built: trial }, slots, turns, 0, diff);
  const model = new Battle({ formatid });
  for (const [set] of sets) set.level = 50;
  try {
    const fit = fitHits(model, read.hits, sets, { training: trainingFor(formatid), fixed: () => false,
      health: true, near: true, paces: read.paces });
    assert.equal(fit.length, 1);
    for (const { slot, patch } of fit) Object.assign(sets[slot.s][slot.i], patch);
    const after = await reconstruct({ ...game, packedTeams: sets.map(team => Teams.pack(team)) });
    assert(after.report.complete);
  } finally { model.destroy(); }
};
