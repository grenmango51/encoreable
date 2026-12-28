import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fitHits, readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';
import { trainingFor } from '../replay-teams.mjs';

const { Battle } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // The approximate upper end of the hit reaches the knockout window.
  // None of the rolls takes all 316 HP of the first spread.
  const play = (spa, hp) => played('gen9championsnationaldex', [
    [{ species: 'Gholdengo', ability: 'Good as Gold', moves: ['Shadow Ball'], evs: { spa, spe: 1 } }],
    [{ species: 'Sinistcha', ability: 'Hospitality', moves: ['Calm Mind'], evs: { hp, atk: 1 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const before = play(0, 17), after = play(32, 0), { formatid, sets } = before;
  const [was, turns] = [before, after].map(game => splitTurns(battleLines(game.observed)));
  const index = turns[1].findIndex(line => line.endsWith('|0 fnt'));
  assert(index >= 0);
  const diff = { turn: 1, index, expected: turns[1][index], actual: was[1][index] };
  const slots = sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: 'p' + (s + 1), name })));
  const { hits, chains } = await readHits({ built: before }, slots, turns, 0, diff);
  const model = new Battle({ formatid });
  try {
    const fit = teams => fitHits(model, hits, teams, { training: trainingFor(formatid), fixed: () => true, chains, steps: 0 });
    for (const set of [...sets, ...after.sets].flat()) set.level = 100;
    assert.equal(fit(sets).unfit, 1);
    assert.equal(fit(after.sets).unfit, 0);
  } finally { model.destroy(); }
};
