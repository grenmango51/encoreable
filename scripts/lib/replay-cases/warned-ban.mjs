import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';

export default async ({ played, readOff, searchReplay }) => {
  const historical = 'gen9ou@@@+move:terablast';
  const game = played(historical, [
    [{ species: 'Kyurem', ability: 'Pressure', moves: ['Dragon Dance', 'Tera Blast'] }],
    [{ species: 'Hypno', ability: 'Forewarn', moves: ['Calm Mind'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const warning = '|-activate|p2a: Hypno|ability: Forewarn|Tera Blast|[of] p1a: Kyurem';
  assert(game.observed.includes(warning));
  assert.equal(formatWhenPlayed('gen9ou', game.observed.filter(l => l !== warning)), 'gen9ou');
  assert.equal(formatWhenPlayed('gen9ou', game.observed), historical);
  const sets = readOff(game);
  assert.deepEqual(sets[0][0].boxes.shownMoves, ['Dragon Dance']);
  assert(sets[0][0].boxes.assumedMoves.includes('Tera Blast'));
  const { built } = await searchReplay({ ...game, sets, known: [false, false] }, null, { opening: 8, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
