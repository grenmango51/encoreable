import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9ou', [
    [{ species: 'Jirachi', ability: 'Serene Grace', item: 'Leftovers', moves: ['Meteor Mash'] }],
    [{ species: 'Vileplume', ability: 'Effect Spore', item: 'Leftovers', moves: ['Strength Sap', 'Moonblast'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2']], 0, '1,2,3,1');
  // The trial boosts instead. Removing the boost and changing
  // the next draw to its low end gives sleep, still one edit away.
  assert(game.observed.includes('|-status|p1a: Jirachi|par|[from] ability: Effect Spore|[of] p2a: Vileplume'));
  const { built } = await searchReplay({ ...game, known: [true, true], sampleSeed: 2, maxTrials: 1 }, null, { opening: 1, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
