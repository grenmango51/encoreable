import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  for (const item of ['Eject Pack', 'White Herb']) {
    const { observed } = played('gen9nationaldex', [
      [{ species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Nasty Plot'], item: 'Focus Sash' },
        { species: 'Golduck', ability: 'Damp', moves: ['Surf'] }],
      [{ species: 'Exeggutor-Alola', ability: 'Frisk', moves: ['Leaf Storm'], item },
        { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
    ], ['team 12', 'team 12'], [['move 1', 'move 1']], 0);
    const now = observed.filter(line => !line.startsWith('|t:|'));
    const at = now.findIndex(l => l.startsWith('|replace|'));
    assert(at > 0 && now[at + 2].endsWith('|' + item));
    const old = now.slice();
    old.splice(at + (item === 'White Herb' ? 2 : 1), 0, ...old.splice(at, 2));
    const then = '|t:|1708267708';
    assert.deepEqual(inTodaysLines([then, ...old]), [then, ...now]);
    assert.deepEqual(inTodaysLines([then, ...now]), [then, ...now]);
    assert.deepEqual(inTodaysLines(old), old);
  }
};
