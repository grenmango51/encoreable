import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const { observed } = played('gen3ou', [
    [{ species: 'Tyranitar', ability: 'Sand Stream', item: 'White Herb', moves: ['Protect', 'Rock Slide'] }],
    [{ species: 'Shedinja', ability: 'Wonder Guard', moves: ['Shadow Ball'] },
      { species: 'Gyarados', ability: 'Intimidate', moves: ['Earthquake'] }],
  ], ['move 1', 'move 1'], [['', 'switch 2'], ['move 2', 'move 1']], 0);
  const dated = observed.map(l => l.startsWith('|t:|') ? '|t:|1780000000' : l);
  const at = dated.indexOf('|-enditem|p1a: Tyranitar|White Herb');
  assert(at > 0 && dated[at - 1].startsWith('|-unboost|'));
  const old = dated.toSpliced(at, 2);
  const hit = old.findIndex(l => l.startsWith('|-damage|p1a: Tyranitar|'));
  assert(hit > at);
  old.splice(hit + 1, 0, ...dated.slice(at, at + 2));
  assert.deepEqual(inTodaysLines(dated), dated);
  assert.deepEqual(inTodaysLines(old), dated);
};
