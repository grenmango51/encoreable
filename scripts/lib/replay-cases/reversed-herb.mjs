import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const { observed } = played('gen9doublesou', [
    [{ species: 'Excadrill', ability: 'Sand Rush', moves: ['Rapid Spin'] },
      { species: 'Chansey', ability: 'Natural Cure', moves: ['Protect'] }],
    [{ species: 'Smeargle', level: 1, ability: 'Own Tempo', moves: ['Splash'] },
      { species: 'Serperior', ability: 'Contrary', item: 'Mirror Herb', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1']], 0);
  const dated = observed.map(l => l.startsWith('|t:|') ? '|t:|1720000000' : l);
  const at = dated.indexOf('|faint|p2a: Smeargle');
  assert.equal(dated[at + 2], '|-unboost|p2b: Serperior|spe|1|[from] item: Mirror Herb');
  const old = dated.slice();
  old.splice(at, 0, ...old.splice(at + 1, 2));
  assert.deepEqual(inTodaysLines(old), dated);
  assert.deepEqual(inTodaysLines(observed), observed);
};
