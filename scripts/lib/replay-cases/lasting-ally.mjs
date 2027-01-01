import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A protective item would explain the missing status but would
  // end the terrain early. An ally can provide the protection.
  const game = played('gen9doublesou', [
    [{ species: 'Rillaboom', ability: 'Grassy Surge', item: 'Terrain Extender', moves: ['Swords Dance'] },
      { species: 'Comfey', ability: 'Flower Veil', moves: ['Calm Mind'] }],
    [{ species: 'Hariyama', ability: 'Guts', item: 'Flame Orb', moves: ['Fling', 'Bulk Up'] },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Defense Curl'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 1, move 1'], ...Array(4).fill(['move 1, move 1', 'move 2, move 1'])], 0);
  const [user, ally] = game.sets[0];
  user.boxes = readOff(game)[0][0].boxes;
  assert.deepEqual(user.boxes.assumedItems, ['Terrain Extender']);
  Object.assign(ally, { ability: 'Triage', boxes: { ability: 'assumed' } });
  const result = await searchReplay({ ...game, known: [false, true], maxTrials: 3 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
  assert.equal(result.sets[0][1].ability, 'Flower Veil');
};
