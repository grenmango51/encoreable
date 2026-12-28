import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const { observed } = played('gen9doublesou', [
    [{ species: 'Ditto', ability: 'Limber', moves: ['Transform'] },
     { species: 'Weezing', ability: 'Levitate', moves: ['Memento'] },
     { species: 'Iron Leaves', ability: 'Quark Drive', item: 'Booster Energy', moves: ['Protect'] }],
    [{ species: 'Gengar', ability: 'Cursed Body', teraType: 'Flying', moves: ['Nasty Plot'] },
     { species: 'Chansey', ability: 'Natural Cure', moves: ['Soft-Boiled'] }],
  ], ['team 123', 'team 12'], [['move 1 1, move 1 2', 'move 1 terastallize, move 1'], ['pass, switch 3', '']], 0);
  const old = observed.map(l => l.startsWith('|t:|') ? '|t:|1724062198' : l);
  assert(old.at(-2).includes('|typechange|'), old.slice(-12).join('\n'));
  assert.deepEqual(inTodaysLines(old), old);
};
