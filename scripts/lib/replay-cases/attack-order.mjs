import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Landorus-Therian', ability: 'Intimidate', item: 'Choice Band', nature: 'Adamant',
      evs: { atk: 252, spe: 252 }, moves: ['Stomping Tantrum'] },
    { species: 'Vaporeon', ability: 'Water Absorb', moves: ['Protect'] }],
    [{ species: 'Landorus-Therian', ability: 'Intimidate', evs: { hp: 252 }, moves: ['Protect'] },
    { species: 'Iron Crown', ability: 'Quark Drive', item: 'Booster Energy', nature: 'Modest',
      evs: { spa: 252, hp: 4 }, moves: ['Volt Switch'] }],
  ], ['team 12', 'team 12'], [['move 1 2, move 1', 'move 1, move 1 2']], 0, '1,2,3,3');
  // The Scarf puts it first but falls short on damage. Replacing
  // it needs Speed investment before a damage roll can be tested.
  const [ours] = readOff(game);
  Object.assign(ours[0], game.sets[0][0], { item: 'Choice Scarf', evs: { atk: 252, spe: 4 } });
  Object.assign(ours[1], game.sets[0][1]);
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 20 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
}
