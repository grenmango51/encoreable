import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // One entrant removed a hazard before it affected the other.
  // Ignoring both hazards also loses the second activation.
  const game = played('gen9doublesou', [
    [{ species: 'Charmander', ability: 'Blaze', moves: ['Growl'], level: 5 },
      { species: 'Vulpix', ability: 'Flash Fire', moves: ['Tail Whip'], level: 5 },
      { species: 'Pecharunt', ability: 'Poison Puppeteer', moves: ['Protect'], evs: { spe: 252 } },
      { species: 'Walking Wake', ability: 'Protosynthesis', moves: ['Protect'] }],
    [{ species: 'Glimmora', ability: 'Toxic Debris', nature: 'Timid', evs: { spe: 252 }, moves: ['Toxic Spikes', 'Protect'] },
      { species: 'Ribombee', ability: 'Shield Dust', moves: ['Sticky Web', 'Dazzling Gleam'] }],
  ], ['team 1234', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['move 1, move 1', 'move 2, move 2'],
    ['switch 3, switch 4', 'move 2, move 1']], 0);
  game.sets[0][2].evs = { spe: 0 };
  for (const item of ['', 'Heavy-Duty Boots']) {
    Object.assign(game.sets[0][3], { item, boxes: { item: 'assumed' } });
    const first = await searchReplay({ ...game, known: [false, true], maxTrials: 1 });
    assert.equal(first.built.report.diffs[0].actual, item ? '|turn|3' : '|-status|p1b: Walking Wake|psn');
    const { built } = await searchReplay({ ...game, known: [false, true], maxTrials: 5 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
