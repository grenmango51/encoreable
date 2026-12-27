import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { chosenMovesMissing } from '../replay-source.mjs';

const { Dex } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played, readOff, searchReplay }) => {
  const play = choice => played('gen9ou', [
    [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Metronome', 'Slack Off'] }],
    [{ species: 'Gardevoir', ability: 'Synchronize', moves: ['Psychic Noise'] }],
  ], ['team 1', 'team 1'], [[choice, 'move 1']], 0, '67,352,873,1815');
  const game = play('move 1'), direct = play('move 2');
  assert(game.observed.includes('|cant|p1a: Slowbro|move: Heal Block|Slack Off'));
  assert(direct.observed.includes('|cant|p1a: Slowbro|move: Heal Block|Slack Off'));
  assert.deepEqual(readOff(direct)[0][0].boxes.shownMoves, ['Slack Off']);
  assert.deepEqual(readOff(game)[0][0].boxes.shownMoves, ['Metronome']);
  const missing = g => chosenMovesMissing(g.observed, 'p1', g.sets[0][0], { moves: ['Metronome'] }, Dex.forFormat(g.formatid));
  assert.deepEqual(missing(direct), ['Slack Off']);
  assert.deepEqual(missing(game), []);
  const { built } = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
