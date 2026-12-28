import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Hoopa-Unbound', ability: 'Magician', moves: ['Psychic'] },
      { species: 'Dondozo', ability: 'Unaware', moves: ['Protect'] }],
    [{ species: 'Heracross', ability: 'Guts', moves: ['Swords Dance'], level: 80, evs: { spe: 252 } },
      { species: 'Vaporeon', ability: 'Water Absorb', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1']], 0);
  Object.assign(game.sets[1][0], { evs: { spe: 0 }, item: 'Choice Scarf', boxes: { item: 'assumed' } });
  const options = { ...game, known: [true, false] };
  const first = await searchReplay({ ...options, maxTrials: 1 });
  assert(first.built.report.diffs[0].actual.endsWith('|[of] p2: Heracross'));
  const result = await searchReplay({ ...options, maxTrials: 5 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
