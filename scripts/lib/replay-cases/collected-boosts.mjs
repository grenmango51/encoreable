import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default function ({ played }) {
  // Three copies of the same stat with a different pair between them.
  // The next move still gets a separate activation.
  const { observed } = played('gen9doublesou@@@+pokemon:espathra', [
    [{ species: 'Greninja', ability: 'Torrent', moves: ['Water Shuriken'] },
     { species: 'Palossand', ability: 'Water Compaction', item: 'Weakness Policy', moves: ['Amnesia'] }],
    [{ species: 'Espathra', ability: 'Opportunist', moves: ['Agility'] },
     { species: 'Torkoal', ability: 'Drought', moves: ['Iron Defense'] }],
  ], ['team 12', 'team 12'], [['move 1 -2, move 1', 'move 1, move 1']], 0);
  const current = observed.map(l => l.startsWith('|t:|') ? '|t:|1720000000' : l);
  const copied = '|-ability|p2a: Espathra|Opportunist|boost', at = current.indexOf(copied);
  assert.equal(current[at + 1], '|-boost|p2a: Espathra|def|6');
  const old = current.toSpliced(at, 4).flatMap(line => {
    if (line === '|-boost|p1b: Palossand|def|2') return [line, copied, '|-boost|p2a: Espathra|def|2'];
    if (line.endsWith('|spa|2|[from] item: Weakness Policy')) return [line, copied, current[at + 2], current[at + 3]];
    return line;
  });
  assert.deepEqual(inTodaysLines(old), current);
  assert.deepEqual(inTodaysLines(current), current);
};
