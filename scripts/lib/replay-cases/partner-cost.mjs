import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Volcarona', ability: 'Flame Body', item: 'Charcoal', nature: 'Bold', evs: { spa: 252 }, moves: ['Fiery Dance'] },
      { species: 'Oricorio', ability: 'Dancer', moves: ['Calm Mind'] }],
    [{ species: 'Rillaboom', ability: 'Overgrow', evs: { hp: 252, spd: 100 }, moves: ['Swords Dance'] },
      { species: 'Slowbro', ability: 'Own Tempo', moves: ['Amnesia'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1']], 0);
  // Life Orb fits the hit but charges the user before the copy.
  // Removing it requires a different investment or another item.
  assert(game.observed.includes('|-activate|p1b: Oricorio|ability: Dancer'));
  const [ours] = readOff(game);
  Object.assign(ours[0], { ability: 'Flame Body', item: 'Life Orb', nature: 'Bold' });
  ours[1] = game.sets[0][1];
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 16 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
