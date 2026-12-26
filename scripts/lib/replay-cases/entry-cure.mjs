import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played }) => {
  for (const item of ['Lum Berry', 'Pecha Berry']) {
    const { observed } = played('gen9ou', [
      [{ species: 'Toxapex', ability: 'Regenerator', moves: ['Toxic Spikes', 'Haze'] }],
      [{ species: 'Dragonite', ability: 'Multiscale', moves: ['Dragon Dance'] },
        { species: 'Haxorus', ability: 'Mold Breaker', item, moves: ['Dragon Dance'] }],
    ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 2', 'switch 2']], 0);
    const at = observed.findIndex(l => l.startsWith('|switch|p2a: Haxorus|'));
    const entrance = observed.slice(at, at + 5);
    const order = entrance.map(line => line.split('|')[1]);
    assert.deepEqual(order, item === 'Lum Berry' ?
      ['switch', '-status', '-enditem', '-curestatus', '-ability'] :
      ['switch', '-status', '-ability', '-enditem', '-curestatus']);
    // Both old entrances printed the cure before the ability. Today
    // only the immediate callback does so. The ordinary update waits.
    const older = entrance.slice();
    older.push(...older.splice(order.indexOf('-ability'), 1));
    assert.deepEqual(inTodaysLines(['|t:|1718607559', ...older]).slice(1), entrance);
  }
};
