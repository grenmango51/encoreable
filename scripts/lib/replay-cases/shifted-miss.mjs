import assert from 'node:assert/strict';
import { redrawAfterSpeed } from '../inference/replay-search.mjs';

export default ({ played }) => {
  const mon = (spe, moves) => ({ species: 'Blissey', ability: 'Natural Cure', moves, evs: { hp: 252, spe } });
  const actions = spe => played('gen3ou', [[mon(4, ['Defense Curl'])], [mon(spe, ['Toxic'])]],
    ['move 1', 'move 1'], [], 0).observed.filter(line => line.startsWith('|move|'));
  // With the same seed, breaking the tie keeps the order but changes a miss.
  const [expected] = actions(8), [actual] = actions(4), [slower] = actions(0);
  assert.equal(expected, actual + '|[miss]');
  assert(!redrawAfterSpeed({ expected, actual: slower }));
  assert(redrawAfterSpeed({ expected, actual }));
};
