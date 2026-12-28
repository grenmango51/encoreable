import assert from 'node:assert/strict';
import { formatWhenPlayed, setsFromLog } from '../replay-source.mjs';

export default async ({ played, readOff, searchReplay }) => {
  const formatid = 'gen9ou@@@+move:terablast';
  const game = played(formatid, [
    [{ species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Bitter Malice', 'Tera Blast'] },
      { species: 'Overqwil', ability: 'Intimidate', moves: ['Spikes'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1'], ['switch 2', 'move 1']], 0);
  // Only the first move settles the actor. It leaves without a reveal.
  const choice = game.observed.find(line => line.startsWith('|move|p1a: Overqwil|Tera Blast|'));
  assert(choice && !game.observed.some(line => line.startsWith('|replace|')));
  assert.throws(() => setsFromLog(game.observed, 'p1', 'gen9ou', { standIn: true }), e => e.conflict?.line === choice);
  assert.equal(formatWhenPlayed('gen9ou', game.observed), formatid);
  assert.equal(formatWhenPlayed('gen9ou', game.observed.map(line =>
    line === choice ? line + '|[from] move: Metronome' : line)), 'gen9ou');
  const { built } = await searchReplay({ ...game, sets: readOff(game), known: [false, false], maxTrials: 60 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
