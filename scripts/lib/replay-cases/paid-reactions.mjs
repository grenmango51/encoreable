import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played, spare }) => {
  const check = (attacker, target, earlier, announcement) => {
    const { observed } = played('gen9nationaldex', [[attacker], target], ['team 1', target.length === 2 ? 'team 12' : 'team 1'],
      [['move 1', 'move 1']], 0);
    const at = observed.findIndex(l => l.endsWith('|[from] steelbeam'));
    assert(at > 0);
    assert.equal(observed[at - Math.sign(earlier)], announcement);
    const old = observed.slice();
    old.splice(at - earlier, 0, ...old.splice(at, 1));
    assert.deepEqual(inTodaysLines(old), observed);
    assert.deepEqual(inTodaysLines(observed), observed);
  };
  check({ species: 'Corviknight', ability: 'Pressure', moves: ['Steel Beam'] },
    [{ species: 'Weezing', level: 5, ability: 'Neutralizing Gas', moves: ['Haze'] }, spare],
    3, '|-ability|p1a: Corviknight|Pressure');
  check({ species: 'Archaludon', ability: 'Stamina', moves: ['Steel Beam'], evs: { spa: 252 } },
    [{ species: 'Iron Boulder', ability: 'Quark Drive', item: 'Air Balloon', moves: ['Substitute'], evs: { spe: 252 } }],
    -1, '|-enditem|p2a: Iron Boulder|Air Balloon');
};
