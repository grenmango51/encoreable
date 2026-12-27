import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played }) => {
  // A fainted Mega reverts off the field. Its side still has just one
  // active target for the following move, whose old line omitted it.
  const { observed } = played('gen9nationaldex', [
    [{ species: 'Tyranitar', ability: 'Unnerve', moves: ['Crunch', 'Block'] }],
    [{ species: 'Banette', level: 40, ability: 'Frisk', item: 'Banettite', moves: ['Shadow Sneak'] },
      { species: 'Dusclops', ability: 'Pressure', moves: ['Calm Mind'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1 mega'], ['', 'switch 2'], ['move 2', 'move 1']], 0);
  const lines = observed.map(l => l.startsWith('|t:|') ? '|t:|1761377277' : l);
  assert(lines.some(l => l.startsWith('|detailschange|p2: ')), lines.join('\n'));
  const i = lines.indexOf('|move|p1a: Tyranitar|Block|p2a: Dusclops');
  assert.equal(lines[i + 1], '|-immune|p2a: Dusclops');
  const old = lines.toSpliced(i, 2, '|move|p1a: Tyranitar|Block||[still]', '|-fail|p1a: Tyranitar');
  assert.deepEqual(inTodaysLines(old), lines);
};
