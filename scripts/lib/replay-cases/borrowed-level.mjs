import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  const format = 'gen9ou';
  const play = formatid => played(formatid, [
    [{ species: 'Zoroark', ability: 'Illusion', moves: ['Dark Pulse'] },
      { species: 'Starly', level: 60, ability: 'Keen Eye', moves: ['Aerial Ace'] }],
    [{ species: 'Ribombee', ability: 'Shield Dust', moves: ['Moonblast'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1']], 0);
  const old = play(format + '@@@illusionlevelmod');
  assert(old.observed.some(l => l.startsWith('|-hint|Illusion Level Mod is active,')));
  const at = date => old.observed.filter(l => !/^\|(?:rule|-hint)\|Illusion Level Mod/.test(l)).map(l =>
    l.startsWith('|t:|') ? '|t:|' + Date.parse(date) / 1000 : l);
  const observed = at('2025-01-28');
  assert(observed.some(l => l.startsWith('|switch|p1a: Starly|Starly, L60,')));
  assert(!verifiedReplay(observed, play(format).observed).match);
  const formatid = formatWhenPlayed(format, observed);
  assert(formatid.includes('illusionlevelmod'));
  for (const date of ['2025-01-24', '2025-01-31']) assert(!formatWhenPlayed(format, at(date)).includes('illusionlevelmod'));
  const { built } = await searchReplay({ ...old, observed, formatid, known: [true, true], maxTrials: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
