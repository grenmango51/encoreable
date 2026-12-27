import assert from 'node:assert/strict';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  const user = { species: 'Slowking', ability: 'Regenerator', moves: ['Future Sight', 'Calm Mind'] };
  const game = played('gen9doublesou', [
    [user, { species: 'Mankey', ability: 'Vital Spirit', moves: ['Bulk Up'] }],
    [{ ...user, evs: { spe: 252 } },
      { species: 'Bronzong', ability: 'Levitate', moves: ['Substitute', 'Iron Defense'], evs: { hp: 252, spd: 252 } }],
  ], ['team 12', 'team 12'], [
    ['move 1 2, move 1', 'move 1 2, move 1'], ['move 2, move 1', 'move 2, move 2'], ['move 2, move 1', 'move 2, move 2'],
  ], 0);
  const old = game.observed.map(l => l.startsWith('|t:|') ? '|t:|1708267708' : l);
  const at = old.indexOf('|-end|p1b: Mankey|move: Future Sight');
  assert(at > 0 && old[at + 3] === '|faint|p1b: Mankey');
  assert.equal(old[at + 6], '|-activate|p2b: Bronzong|move: Substitute|[damage]');
  // Only the two intact hits on opposite sides can trade places.
  old.splice(at, 0, ...old.splice(at + 4, 3));
  assert(verifiedReplay(old, game.observed).match);
  assert(!verifiedReplay(old.toSpliced(at + 2, 1), game.observed).match);
  assert(!verifiedReplay(old.with(at + 2, old[at + 2].replace('p2b:', 'p2a:')), game.observed).match);
  assert(!verifiedReplay(old.map(l => l.startsWith('|t:|') ? '|t:|1767225600' : l), game.observed).match);
  const { built } = await searchReplay({ ...game, observed: old, known: [true, true], maxTrials: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert.equal(built.report.reorderedSlots, 3);
};
