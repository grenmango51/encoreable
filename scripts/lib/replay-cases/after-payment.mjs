import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  for (const item of ['Eject Button', 'Maranga Berry', 'Sitrus Berry', 'Salac Berry']) {
    const low = item === 'Salac Berry';
    const { observed } = played('gen9nationaldex', [
      [{ species: 'Iron Treads', ability: 'Quark Drive', item: 'Booster Energy',
        evs: { spe: 252, [low ? 'spa' : 'atk']: 252, hp: 4 }, moves: ['Stealth Rock', 'Steel Beam'] }],
      [{ species: 'Tornadus', ability: 'Prankster', item, ivs: low ? { spd: 0 } : undefined, evs: { spa: 252, spe: 252, hp: 4 }, moves: ['Heat Wave', 'Tailwind'] },
        { species: 'Pinsir', ability: 'Hyper Cutter', moves: ['Protect'] }],
    ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0);
    const cost = observed.indexOf('|-damage|p1a: Iron Treads|0 fnt|[from] steelbeam');
    const faint = observed.indexOf('|faint|p1a: Iron Treads');
    const used = observed.findIndex(l => l.startsWith(`|-enditem|p2a: Tornadus|${item}`));
    assert(used > 0 && cost > 0 && faint > cost);
    // A Berry triggered by HP goes first. A reaction to the completed
    // move goes after payment, before the user faints.
    assert.equal(used < cost, item === 'Sitrus Berry' || low);
    assert(used < faint && observed[faint + 1] === '|-end|p1a: Iron Treads|Quark Drive|[silent]');
    const older = observed.slice();
    const effects = older.splice(used, item === 'Eject Button' ? 1 : 2);
    older.splice(older.indexOf(observed[faint]) + 2, 0, ...effects);
    assert.deepEqual(inTodaysLines(older), observed);
    assert.deepEqual(inTodaysLines(observed), observed);
  }
};
