import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const { observed } = played('gen9doublesou', [
    [{ species: 'Arcanine', ability: 'Flash Fire', moves: ['Protect'] },
      { species: 'Hawlucha', ability: 'Unburden', item: 'White Herb', moves: ['Protect'] }],
    [{ species: 'Gyarados', ability: 'Intimidate', moves: ['Protect'] },
      { species: 'Slowpoke', ability: 'Own Tempo', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0);
  const dated = observed.map(l => l.startsWith('|t:|') ? '|t:|1727158689' : l);
  const at = dated.indexOf('|-enditem|p1b: Hawlucha|White Herb');
  assert(at > 0 && dated[at + 2] === '|turn|1');
  const old = dated.slice();
  old.splice(at + 1, 0, ...old.splice(at, 2));
  assert.deepEqual(inTodaysLines(dated), dated);
  assert.deepEqual(inTodaysLines(old), dated);
};
