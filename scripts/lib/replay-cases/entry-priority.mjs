import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  // Both items already waited for the other entrants in March 2025.
  // Depending on their holders, either can be first.
  for (const [species, first] of [['Iron Hands', false], ['Iron Bundle', true]]) {
    const { observed } = played('gen9doublesou', [
      [{ species, ability: 'Quark Drive', item: 'Booster Energy', moves: ['Protect'] },
       { species: 'Hawlucha', ability: 'Limber', item: 'White Herb', moves: ['Protect'] }],
      [{ species: 'Gyarados', ability: 'Intimidate', moves: ['Protect'] },
       { species: 'Slowpoke', ability: 'Own Tempo', moves: ['Protect'] }],
    ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0);
    const dated = observed.map(l => l.startsWith('|t:|') ? '|t:|1742745600' : l);
    const items = dated.filter(l => l.startsWith('|-enditem|')).map(l => l.split('|')[3]);
    assert.deepEqual(items, first ? ['Booster Energy', 'White Herb'] : ['White Herb', 'Booster Energy']);
    assert.deepEqual(inTodaysLines(dated), dated);
    assert.deepEqual(inTodaysLines(observed), observed);
  }
};
