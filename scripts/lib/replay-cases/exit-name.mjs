import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';

export default async ({ played, searchReplay }) => {
  const make = format => played(format, [
    [{ species: 'Tyranitar', ability: 'Sand Stream', moves: ['Pursuit'], nature: 'Adamant', evs: { atk: 252 } }],
    [{ species: 'Zoroark-Hisui', name: 'Fox', gender: 'M', ability: 'Illusion', moves: ['Nasty Plot'] },
      { species: 'Slowking-Galar', name: 'Mask', gender: 'M', ability: 'Regenerator', moves: ['Protect'] }],
  ], ['team 1', 'team 12'], [['move 1', 'switch 2'], ['', 'switch 2']], 0);
  const game = make('gen9nationaldex');
  const at = game.observed.indexOf('|faint|p2a: Mask');
  assert(at >= 0);
  const then = game.observed.toSpliced(at, 1, '|replace|p2a: Fox|Zoroark-Hisui, M', '|-end|p2a: Fox|Illusion', '|faint|p2a: Fox');
  const format = (date, lines) => formatWhenPlayed(game.formatid, ['|t:|' + Date.parse(date) / 1000, ...lines]);
  assert(!format('2026-02-09', game.observed).includes('exitnamemod'));
  assert(!format('2026-02-10', then).includes('exitnamemod'));
  const formatid = format('2026-02-09', then);
  const printed = make(formatid).observed;
  const reveal = printed.indexOf(then[at]);
  assert.deepEqual(printed.slice(reveal, reveal + 3), then.slice(at, at + 3));
  const { built } = await searchReplay({ ...game, formatid, observed: then, known: [true, true], maxTrials: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
