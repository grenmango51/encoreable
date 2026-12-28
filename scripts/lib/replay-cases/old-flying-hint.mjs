import assert from 'node:assert/strict';
import { battleLines } from '../protocol.mjs';

export default ({ played }) => {
  const { observed } = played('gen9ou', [
    [{ species: 'Corviknight', ability: 'Pressure', teraType: 'Flying', moves: ['Roost'] }],
    [{ species: 'Gholdengo', ability: 'Good as Gold', moves: ['Shadow Ball'] }],
  ], ['team 1', 'team 1'], [['move 1 terastallize', 'move 1']], 0);
  const now = '|-hint|If a Terastallized Pokemon uses Roost, it remains Flying-type.';
  assert(observed.includes(now));
  const then = observed.map(l => l === now ? l.replace('a Terastallized', 'a Flying Terastallized') : l);
  assert.deepEqual(battleLines(then), battleLines(observed));
};
