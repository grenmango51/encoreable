import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played, bench }) => {
  const evs = { hp: 32, def: 32 };
  const { observed } = played('gen9championsvgc2026regmd', [
    [{ species: 'Dondozo', ability: 'Unaware', evs, moves: ['Order Up'] },
      { species: 'Tatsugiri', ability: 'Commander', evs, item: 'Toxic Orb', moves: ['Protect'] }, ...bench],
    [{ species: 'Slowbro', ability: 'Oblivious', evs, moves: ['Slack Off'] },
      { species: 'Slowking', ability: 'Oblivious', evs, moves: ['Slack Off'] }, ...bench],
  ], ['team 1234', 'team 1234'], [
    ...Array.from({ length: 7 }, () => ['move 1 +1, pass', 'move 1, move 1']),
    ['pass, switch 3', 'pass, pass'], ['move 1 +1, move 1', 'move 1, move 1'],
  ], 0);
  const old = observed.map(l => l.startsWith('|t:|') ? '|t:|1796229896' : l);
  const zero = '|-boost|p1a: Dondozo|atk|0', at = old.findLastIndex(l => l.startsWith('|-damage|p2a: Slowbro|')) + 1;
  assert(old.indexOf(zero) > 0 && old.lastIndexOf(zero) < old.indexOf('|faint|p1b: Tatsugiri') && old.indexOf('|faint|p1b: Tatsugiri') < at);
  assert.deepEqual(inTodaysLines(old.toSpliced(at, 0, zero)), old);
  const raised = old.toSpliced(at, 0, '|-boost|p1a: Dondozo|atk|1');
  assert.deepEqual(inTodaysLines(raised), raised);
  assert.deepEqual(inTodaysLines(observed), observed);

  // The target list still contains both other recipients when the
  // commanding partner is skipped. A single target can change the hit.
  const spread = played('gen9championsvgc2026regmd', [
    [{ species: 'Dondozo', ability: 'Unaware', evs, moves: ['Earthquake'] },
      { species: 'Tatsugiri', ability: 'Commander', evs, moves: ['Protect'] }, ...bench],
    [{ species: 'Slowbro', ability: 'Oblivious', evs, moves: ['Slack Off'] },
      { species: 'Slowking', ability: 'Oblivious', evs, moves: ['Slack Off'] }, ...bench],
  ], ['team 1234', 'team 1234'], [['move 1, pass', 'move 1, move 1']], 0).observed;
  const dated = spread.map(l => l.startsWith('|t:|') ? '|t:|1796348867' : l);
  const position = dated.findIndex(l => l.includes('|[spread] p2a,p2b')) + 1;
  assert(position && dated.some(l => l.includes('|ability: Commander|')));
  const miss = '|-miss|p1a: Dondozo|p1b: Tatsugiri';
  assert.deepEqual(inTodaysLines(dated.toSpliced(position, 0, miss)), dated);
  assert.deepEqual(inTodaysLines(spread), spread);
  for (const lines of [
    dated.toSpliced(position, 0, '|-miss|p1a: Dondozo|p2a: Slowbro'),
    dated.toSpliced(position, 0, miss).map(l => l.replace('[spread] p2a,p2b', '[spread] p2a')),
    dated.toSpliced(position, 0, miss).map(l => l.replace('|t:|1796348867', '|t:|1797000000')),
  ]) assert.deepEqual(inTodaysLines(lines), lines);
};
