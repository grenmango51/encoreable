import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  for (const fainted of [true, false]) {
    const { observed } = played('gen9ou', [
      [{ species: 'Ting-Lu', ability: 'Vessel of Ruin', moves: ['Stealth Rock', 'Earthquake'] }],
      [{ species: 'Clefable', ability: 'Unaware', level: 1, moves: ['Calm Mind'] },
        { species: 'Kingambit', ability: 'Supreme Overlord', item: 'Air Balloon', moves: ['Protect'] }],
    ], ['team 1', 'team 12'], [
      ['move 1', 'move 1'], ...(fainted ? [['move 2', 'move 1'], ['', 'switch 2']] : [['move 1', 'switch 2']]),
    ], 0);
    const line = '|-item|p2a: Kingambit|Air Balloon';
    const at = observed.indexOf(line);
    const hit = observed.findIndex(l => l.startsWith('|-damage|p2a: Kingambit|'));
    assert(hit > 0 && at === hit + (fainted ? 3 : 1));
    const old = observed.toSpliced(at, 1).toSpliced(hit, 1, line, observed[hit] + '|[of] p1a: Ting-Lu');
    assert.deepEqual(inTodaysLines(old), observed);
    assert.deepEqual(inTodaysLines(observed), observed);
    const unrelated = old.with(hit + 1, old[hit + 1].replace('Stealth Rock', 'psn'));
    assert.equal(inTodaysLines(unrelated)[hit], line);
  }
};
