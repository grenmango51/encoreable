import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fitHits, readHits } from '../inference/hit-fit.mjs';
import { splitTurns } from '../reconstruct.mjs';
import { battleLines } from '../protocol.mjs';
import { trainingFor } from '../replay-teams.mjs';

const { Battle } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // The damage event changes the amount before the last rounding.
  // The same whole loss can fit more than one maximum.
  const play = hp => played('gen9ou', [
    [{ species: 'Sinistcha', ability: 'Heatproof', moves: ['Calm Mind'], evs: { hp } }],
    [{ species: 'Gengar', ability: 'Cursed Body', moves: ['Will-O-Wisp'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0, '1,2,3,7');
  const games = [216, 248].map(play);
  assert.deepEqual(...games.map(g => battleLines(g.observed)));
  const turns = splitTurns(battleLines(games[0].observed));
  assert(turns[1].some(l => l.endsWith('|[from] brn')));
  const slots = [{ s: 0, i: 0, side: 'p1', name: 'Sinistcha' }];
  const reads = [];
  for (const built of games) {
    reads.push(await readHits({ built }, slots, turns, 0, { turn: 1, index: turns[1].length }));
  }
  const maxima = reads.map(r => r.lines.at(-1).max);
  assert.notEqual(...maxima);
  const { formatid } = games[0], model = new Battle({ formatid });
  for (const set of games.flatMap(g => g.sets.flat())) set.level = 100;
  for (const { hits, chains } of reads) for (const { sets } of games) assert.equal(fitHits(model, hits, sets, { training: trainingFor(formatid), fixed: () => true, chains, steps: 0 }).unfit, 0);
  model.destroy();
};
