import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // A fixed team that cannot deal this hit, even with other dice.
  // The search ends there from every start, and says so soon.
  const game = played('gen9ou', [
    [{ species: 'Donphan', ability: 'Sturdy', evs: { hp: 4, atk: 252 }, moves: ['Rapid Spin', 'Defense Curl'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', evs: { def: 252 }, moves: ['Calm Mind'] }],
  ], ['team 1', 'team 1'], [['move 2', 'move 1'], ['move 1', 'move 1']], 0);
  Object.assign(game.sets[0][0], { evs: { hp: 4 }, nature: 'Modest' });
  const first = await searchReplay({ ...game, known: [true, true] }, { opening: true });
  const again = await first.more(() => true);
  const last = await searchReplay({ ...game, known: [true, true] });
  assert(!last.built.report.complete);
  for (const { built } of [first, again, last]) {
    assert.match(built.report.diffs[0].expected, /^\|-damage\|p2a: Blissey/);
    assert.match(built.report.diffs[0].actual, /^\|-damage\|p2a: Blissey/);
  }
  assert(last.work.probes < 2000, String(last.work.probes));
};
