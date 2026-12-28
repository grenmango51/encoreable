import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played, bench, spare }) => {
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
  const pair = [{ species: 'Dondozo', ability: 'Unaware', evs, moves: ['Earthquake'] },
    { species: 'Tatsugiri', ability: 'Commander', evs, moves: ['Protect'] }, ...bench];
  const spread = played('gen9championsvgc2026regmd', [
    pair,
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

  // The spread tag omits protected and immune targets. They were
  // still there when Showdown decided the move was spread.
  const blocked = played('gen9championsvgc2026regmd', [
    pair,
    [{ species: 'Garchomp', ability: 'Rough Skin', evs, moves: ['Earthquake', 'Protect'] },
      { species: 'Pelipper', ability: 'Drizzle', evs, moves: ['Protect', 'Tailwind'] }, ...bench],
  ], ['team 1234', 'team 1234'], [
    ['move 1, pass', 'move 1, move 2'], ['move 1, pass', 'move 2, move 1'],
  ], 0).observed.map(l => l.startsWith('|t:|') ? '|t:|1796348867' : l);
  const extra = blocked.flatMap(l => l.includes('|[spread]') ? [l, `|-miss|${l.split('|')[2]}|p1b: Tatsugiri`] : [l]);
  assert.equal(extra.length, blocked.length + 3);
  assert.deepEqual(inTodaysLines(extra), blocked);
  assert.deepEqual(inTodaysLines(blocked), blocked);

  // An ability can announce that the user's ally also received the move.
  for (const [species, ability, move] of [['Oranguru', 'Telepathy', 'Trick Room'], ['Raichu', 'Lightning Rod', 'Nuzzle']]) {
    const abilityLog = played('gen9championsvgc2026regmd', [
      [{ ...pair[0], moves: ['Order Up'] }, pair[1], ...bench],
      [{ species: 'Bellibolt', ability: 'Electromorphosis', evs, moves: ['Discharge'] },
        { species, ability, evs, moves: [move] }, ...bench],
    ], ['team 1234', 'team 1234'], [['move 1 +2, pass', species === 'Raichu' ? 'move 1, move 1 +1' : 'move 1, move 1']], 0)
      .observed.map(l => l.startsWith('|t:|') ? '|t:|1796348867' : l);
    const pos = abilityLog.findIndex(l => l.endsWith('|[spread] p1a')) + 1;
    assert(pos && abilityLog[pos].includes(ability));
    assert.deepEqual(inTodaysLines(abilityLog.toSpliced(pos, 0, '|-miss|p2a: Bellibolt|p1b: Tatsugiri')), abilityLog);
  }

  // Both partners are commanding. The other miss does not establish
  // a second recipient, and this move really did use spread damage.
  const mirror = played('gen9championsvgc2026regmd', [pair, pair], ['team 1234', 'team 1234'],
    [['move 1, pass', 'move 1, pass']], 0).observed.map(l => l.startsWith('|t:|') ? '|t:|1796348867' : l);
  const twoMisses = mirror.flatMap(l => l.startsWith('|move|p1a: Dondozo|')
    ? [l + '|[spread] p2a', miss, '|-miss|p1a: Dondozo|p2b: Tatsugiri'] : [l]);
  assert.equal(twoMisses.length, mirror.length + 2);
  assert.deepEqual(inTodaysLines(twoMisses), twoMisses);

  // With no hit and only the named target left, keep its protection
  // or its actual miss. Only a miss puts a tag on today's move.
  for (const [choice, seed, tag] of [['move 1', '1,2,3,4', ''], ['move 2 +2', '3,2,3,4', '|[miss]']]) {
    const one = played('gen9championsvgc2026regmd', [
      [{ ...pair[0], moves: ['Protect', 'Order Up'] }, pair[1], ...bench],
      [{ species: 'Garchomp', ability: 'Rough Skin', evs, moves: ['Rock Slide'] },
        { species: 'Primarina', ability: 'Torrent', evs, moves: ['Protect'] }, ...bench],
    ], ['team 1234', 'team 1234'], [[choice + ', pass', 'move 1, move 1']], 0, seed)
      .observed.map(l => l.startsWith('|t:|') ? '|t:|1796348867' : l);
    const move = '|move|p2a: Garchomp|Rock Slide|p1a: Dondozo';
    const i = one.indexOf(move + tag);
    assert(i > 0, one.filter(l => l.includes('Rock Slide')).join());
    const earlier = one.toSpliced(i, 1, move + '|[spread] ', '|-miss|p2a: Garchomp|p1b: Tatsugiri');
    assert.deepEqual(inTodaysLines(earlier), one);
  }

  // The simulator still announces misses on a field-wide effect.
  const field = played('gen9championsvgc2026regmd', [
    pair, [{ species: 'Primarina', ability: 'Torrent', evs, moves: ['Perish Song'] }, ...bench, spare],
  ], ['team 1234', 'team 1234'], [['move 1, pass', 'move 1, move 1']], 0)
    .observed.map(l => l.startsWith('|t:|') ? '|t:|1796348867' : l);
  assert(field.includes('|-miss|p2a: Primarina|p1b: Tatsugiri'));
  assert.deepEqual(inTodaysLines(field), field);
};
