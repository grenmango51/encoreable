import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';

export default async ({ played, searchReplay }) => {
  const make = format => played(format, [
    [{ species: 'Zoroark-Hisui', name: 'Fox', ability: 'Illusion', moves: ['Nasty Plot'] },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Heal Bell'] },
      { species: 'Heatran', ability: 'Flash Fire', moves: ['Protect'] }],
    [{ species: 'Mew', ability: 'Synchronize', moves: ['Thunder Wave', 'Swords Dance'] }],
  ], ['team 123', 'team 1'], [['move 1', 'move 1'], ['switch 2', 'move 2'], ['move 1', 'move 2']], 0);
  const game = make('gen9nationaldex');
  const at = game.observed.indexOf('|-curestatus|p1: Fox|par|[msg]');
  assert(at >= 0);
  const then = game.observed.with(at, '|-curestatus|p1: Heatran|par|[msg]');
  const format = date => formatWhenPlayed(game.formatid, ['|t:|' + Date.parse(date) / 1000, ...then]);
  for (const date of ['2026-02-01', '2026-12-08']) assert(!format(date).includes('benchednamemod'));
  const historical = make(format('2026-03-31'));
  assert(historical.observed.includes(then[at]), historical.observed.slice(-8).join('\n'));
  const { built } = await searchReplay({ ...game, formatid: historical.formatid, observed: then, known: [true, true], maxTrials: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
