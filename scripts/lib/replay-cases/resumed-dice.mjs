import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // A fixed team that cannot deal this hit, even with other dice.
  // Search orders resume it until the search tries a new seed.
  const game = played('gen9ou', [
    [{ species: 'Donphan', ability: 'Sturdy', evs: { hp: 4, atk: 252 }, moves: ['Rapid Spin', 'Defense Curl'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', evs: { def: 252 }, moves: ['Calm Mind'] }],
  ], ['team 1', 'team 1'], [['move 2', 'move 1'], ['move 1', 'move 1']], 0);
  Object.assign(game.sets[0][0], { evs: { hp: 4 }, nature: 'Modest' });
  const first = await searchReplay({ ...game, known: [true, true] }, null, { pause: true });
  const again = await first.more(() => true);
  const { probes, reused } = again.work;
  const repair = await again.more(() => true);
  assert.match(repair.built.report.diffs[0].expected, /^\|-damage\|p2a: Blissey/);
  assert.deepEqual(repair.built.report.diffs, first.built.report.diffs);
  assert.equal(repair.work.probes, probes);
  assert(repair.work.reused > reused);
  const same = await repair.more(() => true);
  assert.equal(same.work.probes, probes);
  const fresh = await same.more(() => true);
  assert(fresh.work.probes > probes);
};
