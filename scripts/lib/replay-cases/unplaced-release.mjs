import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default ({ played }) => {
  const { observed } = played('gen3ou', [
    [{ species: 'Snorlax', item: 'Leftovers', ability: 'Thick Fat', moves: ['Substitute'] },
      { species: 'Dragonite', ability: 'Inner Focus', moves: ['Wrap'], evs: { spe: 252 }, nature: 'Jolly' }],
    [{ species: 'Regice', ability: 'Clear Body', moves: ['Amnesia', 'Ice Beam'] }],
  ], ['move 1', 'move 1'], [['switch 2', 'move 1'], ['move 1', 'move 2'], ['switch 2', '']], 0);
  const dated = observed.map(l => l.startsWith('|t:|') ? '|t:|1700000000' : l);
  const i = dated.findIndex(l => l.endsWith('|[partiallytrapped]|[silent]'));
  assert(i > 0 && dated[i + 1].startsWith('|-heal|'));
  const old = inTodaysLines(dated.toSpliced(i, 1));
  assert(verifiedReplay(old, dated).match);
  const swapped = dated.toSpliced(i, 2, dated[i + 1], dated[i]);
  assert(verifiedReplay(old, swapped).match);
  assert(!verifiedReplay(dated, swapped).match);
  assert(!verifiedReplay(old, dated.toSpliced(i + 1, 1)).match);
};
