import assert from 'node:assert/strict';
import { battleLines } from '../protocol.mjs';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  const { observed } = played('gen3ou', [
    [{ species: 'Celebi', ability: 'Natural Cure', level: 50, evs: { hp: 1 }, moves: ['Calm Mind'] },
     { species: 'Skarmory', ability: 'Keen Eye', moves: ['Spikes'] }],
    [{ species: 'Tyranitar', ability: 'Sand Stream', moves: ['Toxic', 'Pursuit'] }],
  ], ['move 1', 'move 1'], [['switch 2', 'move 2']], 0);
  const i = observed.indexOf('|faint|p1a: Celebi');
  assert(i > 0);
  const cure = '|-curestatus|p1a: Celebi|tox|[from] ability: Natural Cure|[silent]';
  const old = inTodaysLines(observed.toSpliced(i, 2, cure, observed[i + 1], observed[i]));
  assert(old.includes(cure));
  assert.deepEqual(battleLines(old), battleLines(observed));
  assert(battleLines([cure]).includes(cure));
};
