import assert from 'node:assert/strict';

export default async ({ played, readOff }) => {
  // A copied move locked the holder before its own choice ran.
  // The failed choice did not establish a lock of its own.
  const game = played('gen9doublesou', [
    [{ species: 'Oricorio', ability: 'Dancer', nature: 'Brave', ivs: { spe: 0 }, moves: ['Quiver Dance', 'Revelation Dance'] },
      { species: 'Ditto', ability: 'Limber', nature: 'Timid', evs: { spe: 252 }, item: 'Choice Band', moves: ['Transform'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Life Dew'] },
      { species: 'Chansey', ability: 'Natural Cure', moves: ['Life Dew'] }],
  ], ['team 12', 'team 12'], [
    ['move 1, move 1 -1', 'move 1, move 1'],
    ['move 2 1, move 1', 'move 1, move 1'],
    ['move 1, move 2 2', 'move 1, move 1'],
  ], 0);
  assert(game.observed.includes('|move|p1b: Ditto|Quiver Dance||[still]'));
  assert(game.observed.includes('|move|p1b: Ditto|Revelation Dance|p2b: Chansey'));
  const [, holder] = readOff(game)[0];
  assert(!holder.boxes.barredItems?.includes(game.sets[0][1].item));
};
