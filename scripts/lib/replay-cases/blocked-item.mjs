import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';
import { formatWhenPlayed } from '../replay-source.mjs';

export default async ({ played, readOff, searchReplay }) => {
  const dated = lines => lines.map(l => l.startsWith('|t:|') ? '|t:|1741860000' : l);
  const game = played('gen9nationaldex', [
    [{ species: 'Slowking', ability: 'Regenerator', moves: ['Psychic Noise'] }],
    [{ species: 'Snorlax', ability: 'Immunity', item: 'Shell Bell', moves: ['Body Slam'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const old = dated(game.observed), at = old.indexOf('|move|p2a: Snorlax|Body Slam|p1a: Slowking');
  assert(at > 0 && old[at + 1].startsWith('|-damage|p1a: Slowking|'));
  old[at] = '|move|p2a: Snorlax|Body Slam||[still]';
  old.splice(at + 2, 0, '|cant|p1a: Slowking|move: Heal Block|Shell Bell');
  const observed = inTodaysLines(old), formatid = formatWhenPlayed('gen9nationaldex', observed);
  assert(formatid.includes('blockeditemmod'));
  const [holder] = readOff({ ...game, observed, formatid })[1];
  assert.equal(holder.item, 'Shell Bell');
  assert.equal(holder.boxes.item, 'read');
  const { built } = await searchReplay({ ...game, observed, formatid, known: [true, true], maxTrials: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  for (const effect of ['Recover', 'Life Orb']) {
    const other = old.with(at + 2, `|cant|p1a: Slowking|move: Heal Block|${effect}`);
    assert.deepEqual(inTodaysLines(other), other);
  }
  const modern = old.map(l => l.startsWith('|t:|') ? '|t:|1750000000' : l);
  assert.deepEqual(inTodaysLines(modern), modern);

  // The last hit can also block the opponent's residual drain.
  const seeded = played('gen9ou', [
    [{ species: 'Serperior', ability: 'Contrary', moves: ['Leech Seed'] }],
    [{ species: 'Slowking', ability: 'Regenerator', moves: ['Psychic Noise'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const lines = dated(seeded.observed);
  const hit = lines.indexOf('|move|p2a: Slowking|Psychic Noise|p1a: Serperior');
  const cost = lines.findIndex(l => l.endsWith('|[from] Leech Seed|[of] p1a: Serperior'));
  assert(hit > 0 && cost > hit);
  const prior = lines.toSpliced(cost + 1, 0, '|cant|p2a: Slowking|move: Heal Block|Leech Seed');
  prior[hit] = '|move|p2a: Slowking|Psychic Noise||[still]';
  assert.deepEqual(inTodaysLines(prior), lines);
};
