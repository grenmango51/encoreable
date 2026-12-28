import assert from 'node:assert/strict';
import { formatWhenPlayed, setsFromLog } from '../replay-source.mjs';

export default async ({ played, readOff, searchReplay }) => {
  const formatid = 'gen9ou@@@+move:acupressure';
  const game = played(formatid, [
    [{ species: 'Qwilfish-Hisui', ability: 'Intimidate', moves: ['Rest', 'Sleep Talk', 'Acupressure'] }],
    [{ species: 'Maushold', ability: 'Technician', moves: ['Super Fang', 'Tidy Up'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0, '3,2,3,4');
  const called = game.observed.find(line => line.includes('|Acupressure|'));
  assert(called?.endsWith('|[from] move: Sleep Talk'));
  assert.throws(() => setsFromLog(game.observed, 'p1', 'gen9ou', { standIn: true }), e => e.conflict?.line === called);
  assert.equal(formatWhenPlayed('gen9ou', game.observed), formatid);
  assert.equal(formatWhenPlayed('gen9ou', game.observed.map(l =>
    l === called ? l.replace('move: Sleep Talk', 'move: Metronome') : l)), 'gen9ou');
  const { built } = await searchReplay({ ...game, sets: readOff(game), known: [false, false], maxTrials: 30 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
