import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Hoopa-Unbound', ability: 'Magician', moves: ['Dark Pulse', 'Protect'] },
      { species: 'Dondozo', ability: 'Unaware', moves: ['Protect', 'Rest'] }],
    [{ species: 'Landorus', ability: 'Sheer Force', moves: ['Earth Power'], level: 49, evs: { spa: 252 } },
      { species: 'Vaporeon', ability: 'Water Absorb', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 2, move 2', 'move 1 2, move 1'], ['move 1 1, move 1', 'move 1 2, move 1']], 0);
  Object.assign(game.sets[1][0], { evs: { spa: 0 }, nature: 'Adamant', item: 'Life Orb', boxes: { item: 'assumed' } });
  const first = await searchReplay({ ...game, known: [false, false], maxTrials: 1 });
  assert(first.built.report.diffs[0].actual.endsWith('|[of] p2: Landorus'));
  const result = await searchReplay({ ...game, known: [false, false], maxTrials: 16 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
