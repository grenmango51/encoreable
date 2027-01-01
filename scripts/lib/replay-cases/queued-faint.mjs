import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  for (const item of ['Rocky Helmet', '']) {
    const { observed } = played('gen9ou', [
      [{ species: 'Great Tusk', ability: 'Protosynthesis', moves: ['Bulk Up', 'Headlong Rush'], item: 'Focus Sash', evs: { atk: 252 } }],
      [{ species: 'Iron Valiant', ability: 'Quark Drive', item, evs: { spe: 252, spa: 252 }, moves: ['Moonblast', 'Destiny Bond'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0);
    const bond = '|-activate|p2a: Iron Valiant|move: Destiny Bond';
    const target = observed.indexOf('|faint|p2a: Iron Valiant');
    const attacker = observed.indexOf('|faint|p1a: Great Tusk');
    assert(target > 0 && attacker > target);
    assert.equal(observed.includes(bond), !item);
    assert.deepEqual(inTodaysLines(observed), observed);
    if (item) assert.deepEqual(inTodaysLines(observed.toSpliced(target + 1, 0, bond)), observed);
  }
  // A Mega reverts between its own faint and the target's.
  const { observed } = played('gen9nationaldex', [
    [{ species: 'Glalie', ability: 'Inner Focus', moves: ['Explosion'], item: 'Glalitite', evs: { atk: 252 } }],
    [{ species: 'Iron Valiant', ability: 'Quark Drive', evs: { spe: 252 }, moves: ['Destiny Bond'] }],
  ], ['team 1', 'team 1'], [['move 1 mega', 'move 1']], 0);
  const target = observed.indexOf('|faint|p2a: Iron Valiant');
  assert.match(observed[target - 1], /^\|detailschange\|.*\|\[silent\]$/);
  const bond = '|-activate|p2a: Iron Valiant|move: Destiny Bond';
  assert.deepEqual(inTodaysLines(observed), observed);
  assert.deepEqual(inTodaysLines(observed.toSpliced(target + 1, 0, bond)), observed);
};
