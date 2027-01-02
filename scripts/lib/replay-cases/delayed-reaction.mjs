import assert from 'node:assert/strict';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  const setter = { species: 'Slowking', ability: 'Regenerator', moves: ['Future Sight'] };
  const safe = { species: 'Weavile', ability: 'Pressure', moves: ['Swords Dance'] };
  for (const move of ['Slack Off', 'Substitute']) {
    const target = { species: 'Bellibolt', ability: 'Electromorphosis', item: 'Air Balloon', moves: [move] };
    const game = played('gen9ou', [[setter, safe], [setter, target]], ['team 12', 'team 12'],
      [['move 1', 'move 1'], ['switch 2', 'switch 2'], ['move 1', 'move 1']], 0);
    const now = game.observed, first = now.indexOf('|-immune|p1a: Weavile') - 1;
    const end = now.indexOf('|-enditem|p2a: Bellibolt|Air Balloon') + 1;
    assert(first > 0 && end > first + 4);
    const reversed = now.slice();
    reversed.splice(first, 0, ...reversed.splice(first + 2, end - first - 2));
    const old = reversed.map(l => l.startsWith('|t:|') ? '|t:|1708267708' : l);
    assert(!verifiedReplay(reversed, now).match);
    assert(verifiedReplay(old, now).match);
    assert(!verifiedReplay(old, now.toSpliced(end - 1, 1)).match);
    assert(!verifiedReplay(old, now.with(end - 1, '|-enditem|p1a: Weavile|Air Balloon')).match);
    const { built } = await searchReplay({ ...game, observed: old, known: [true, true], maxTrials: 1 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
    assert.equal(built.report.reorderedSlots, 3);
  }
};
