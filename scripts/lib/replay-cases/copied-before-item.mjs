import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';
import { battleLines } from '../protocol.mjs';

export default function ({ played }) {
  // The announcement of a copied ability can itself have effects.
  // They belong after the copy and before the holder's item.
  for (const [species, ability] of [['Meowscarada', 'Protean'], ['Landorus-Therian', 'Intimidate']]) {
    const game = played('gen9ou', [
      [{ species: 'Gardevoir', ability: 'Trace', item: 'Air Balloon', moves: ['Protect'] }],
      [{ species, ability, moves: ['Protect'] }],
    ], ['team 1', 'team 1'], [], 0);
    const lines = ['|t:|1708267708', ...battleLines(game.observed).filter(l => !l.startsWith('|t:|'))];
    const copy = lines.findIndex(l => l.includes('|[from] ability: Trace|'));
    const item = lines.findIndex(l => l.endsWith('|Air Balloon'));
    assert(copy > 0 && copy < item);
    const old = lines.toSpliced(copy, item - copy + 1, lines[item], ...lines.slice(copy + 1, item), lines[copy]);
    assert.deepEqual(inTodaysLines(old), lines);
    assert.deepEqual(inTodaysLines(lines), lines);
  }
}
