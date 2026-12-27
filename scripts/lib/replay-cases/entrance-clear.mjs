import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const { observed } = played('gen3ou', [
    [{ species: 'Medicham', ability: 'Pure Power', item: 'White Herb', moves: ['Protect', 'Brick Break'] }],
    [{ species: 'Smeargle', level: 10, ability: 'Own Tempo', moves: ['Hail'] },
      { species: 'Gyarados', ability: 'Intimidate', moves: ['Roar'] }],
  ], ['move 1', 'move 1'], [['move 2', 'move 1'], ['', 'switch 2']], 0);
  const dated = observed.map(l => l.startsWith('|t:|') ? '|t:|1780000000' : l);
  const at = dated.indexOf('|-enditem|p1a: Medicham|White Herb');
  assert(at > 0 && dated[at - 1].startsWith('|-unboost|'));
  const old = dated.toSpliced(at, 2);
  old.splice(old.lastIndexOf('|upkeep'), 0, ...dated.slice(at, at + 2));
  assert.deepEqual(inTodaysLines(dated), dated);
  assert.deepEqual(inTodaysLines(old), dated);
};
