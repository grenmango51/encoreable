import assert from 'node:assert/strict';
import { readHits } from '../inference/hit-fit.mjs';
import { splitTurns } from '../reconstruct.mjs';
import { battleLines } from '../protocol.mjs';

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
  for (const read of reads) for (const max of maxima) assert.equal(read.missedHP('p1 Sinistcha')(max), 0);
};
