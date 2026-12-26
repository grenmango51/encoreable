import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The slot the request offers never changes. It becomes a different
  // attack after selection in each battle and names its base in [from].
  for (const [species, ability, shown] of [
    ['Pelipper', 'Drizzle', 'Hydro Vortex'], ['Torkoal', 'Drought', 'Inferno Overdrive'],
  ]) {
    const game = played('gen9nationaldex', [
      [{ species: 'Kingdra', ability: 'Swift Swim', item: 'Normalium Z', moves: ['Weather Ball'] }],
      [{ species, ability, moves: ['Protect'] }],
    ], ['team 1', 'team 1'], [['move 1 zmove', 'move 1']], 0);
    assert(game.observed.some(l => l.includes('|' + shown + '|') && l.includes('|[from] move: Weather Ball')));
    const sets = readOff(game);
    const user = sets[0][0];
    assert.equal(user.item, 'Normalium Z');
    assert.deepEqual(user.boxes.shownMoves, ['Weather Ball']);
    const { built, work } = await searchReplay({ ...game, sets, known: [false, false] });
    assert(built.report.complete && work.rebuilds <= 30, JSON.stringify(built.report.diffs[0]));
  }
};
