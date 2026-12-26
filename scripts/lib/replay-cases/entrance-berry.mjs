import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

// Each entrant used to finish before the next. Today only the
// immediate cure still comes before the other entrant's status.
export default function ({ played }) {
  const mon = (species, ability, moves, item = '', level = 100) => ({ species, ability, moves, item, level });
  for (const item of ['Lum Berry', 'Pecha Berry']) {
    const { observed } = played('gen9doublesou', [
      [mon('Glimmora', 'Toxic Debris', ['Toxic Spikes']), mon('Hatterene', 'Magic Bounce', ['Calm Mind', 'Dazzling Gleam'])],
      [mon('Eevee', 'Run Away', ['Growl'], '', 10), mon('Pikachu', 'Static', ['Growl'], '', 10),
        mon('Raichu', 'Static', ['Protect'], item), mon('Slowbro', 'Regenerator', ['Protect'])],
    ], ['team 12', 'team 1234'], [['move 1, move 1', 'move 1, move 1'], ['move 1, move 2', 'move 1, move 1'],
      ['', 'switch 3, switch 4']], 0);
    const dated = observed.map(l => l.startsWith('|t:|') ? '|t:|1732372862' : l);
    const old = dated.slice(), at = old.indexOf('|-status|p2a: Raichu|tox');
    const eat = old.indexOf(`|-enditem|p2a: Raichu|${item}|[eat]`);
    assert(at > 0 && eat > at);
    old.splice(at + 1, 0, ...old.splice(eat, 2));
    assert.deepEqual(inTodaysLines(old), dated);
  }
}
