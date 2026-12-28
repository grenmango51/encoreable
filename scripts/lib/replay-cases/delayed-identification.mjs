import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default function ({ played }) {
  // Before the stat item waited for entry to finish, only the other
  // holder still had an item for the slower entrant to identify.
  for (const lead of ['team 12', 'team 21']) {
    const { observed } = played('gen9doublesou', [
      [{ species: 'Sneasler', ability: 'Unburden', item: 'White Herb', moves: ['Swords Dance'] },
        { species: 'Clefairy', ability: 'Friend Guard', item: 'Eviolite', moves: ['Calm Mind'] }],
      [{ species: 'Incineroar', ability: 'Intimidate', moves: ['Swords Dance'] },
        { species: 'Dusclops', ability: 'Frisk', moves: ['Calm Mind'] }],
    ], [lead, 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0);
    const dated = observed.map(l => l.startsWith('|t:|') ? '|t:|1710000000' : l);
    const i = dated.findIndex(l => l.includes('|[from] ability: Frisk|'));
    const seen = dated.slice(i, i + 2).find(l => l.includes('|Eviolite|'));
    assert(dated[i + 2].endsWith('|White Herb'));
    const old = dated.toSpliced(i, 4, dated[i + 2], dated[i + 3], seen + '|[identify]');
    assert.deepEqual(inTodaysLines(old), dated);
    assert.deepEqual(inTodaysLines(dated), dated);
    const both = old.toSpliced(i + 2, 1, dated[i], dated[i + 1]);
    assert.deepEqual(inTodaysLines(both), dated);
  }
}
