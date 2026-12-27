import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The partners trade places in two sorts on the same turn.
  const game = played('gen9doublesou', [
    [{ species: 'Krookodile', ability: 'Intimidate', moves: ['Crunch'] },
      { species: 'Excadrill', ability: 'Mold Breaker', moves: ['Swords Dance'], evs: { spe: 32 } }],
    [{ species: 'Weezing', ability: 'Neutralizing Gas', moves: ['Haze'], level: 5 },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1']], 0, '1,2,3,17');
  const at = game.observed.findIndex(l => l.endsWith('|ability: Neutralizing Gas'));
  assert(game.observed[at + 1].startsWith('|-ability|p1b: Excadrill|'));
  assert(game.observed[at + 2].startsWith('|-ability|p1a: Krookodile|'));
  const result = await searchReplay({ ...game, known: [false, true], maxTrials: 12 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
