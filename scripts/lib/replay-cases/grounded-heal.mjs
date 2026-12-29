import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The missing terrain heal can be the first sign of an item.
  const game = played('gen9ou', [
    [{ species: 'Zapdos-Galar', ability: 'Defiant', item: 'Iron Ball', moves: ['Drill Peck'] }],
    [{ species: 'Rillaboom', ability: 'Grassy Surge', moves: ['Fake Out'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  assert(game.observed.some(l => l.startsWith('|-heal|p1a: Zapdos|') && l.endsWith('Grassy Terrain')));
  Object.assign(game.sets[0][0], { item: '', boxes: { item: 'assumed' } });
  const result = await searchReplay({ ...game, known: [false, true], maxTrials: 6 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
