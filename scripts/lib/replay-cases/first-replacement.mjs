import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Tyranitar', ability: 'Sand Stream', moves: ['Knock Off'], evs: { atk: 252 }, nature: 'Adamant' },
      { species: 'Excadrill', ability: 'Sand Force', moves: ['Iron Head'], evs: { spe: 252 }, item: 'Air Balloon' },
      { species: 'Gholdengo', ability: 'Good as Gold', moves: ['Nasty Plot'] }],
    [{ species: 'Corviknight', ability: 'Unnerve', moves: ['Iron Defense'] },
      { species: 'Ceruledge', ability: 'Flash Fire', moves: ['Bitter Blade'], item: 'Choice Scarf',
        evs: { atk: 252, spe: 204 }, nature: 'Adamant' },
      { species: 'Sceptile', ability: 'Overgrow', moves: ['Leaf Blade'] }],
  ], ['team 123', 'team 123'], [['move 1 2, move 1 2', 'move 1, move 1 2'], ['pass, switch 3', 'pass, switch 3']], 0, '1,2,3,2');
  // The replacement came first, but with Sand Rush the Speed that
  // puts it there can make Excadrill move before the knockout.
  assert(!game.observed.some(l => l.startsWith('|move|p1b: Excadrill|')));
  assert.deepEqual(game.observed.filter(l => l.startsWith('|switch|')).slice(-2).map(l => l.split('|')[2]),
    ['p1b: Gholdengo', 'p2b: Sceptile']);
  const [ours] = readOff(game);
  for (const i of [0, 2]) ours[i] = game.sets[0][i];
  Object.assign(ours[1], { ability: 'Sand Rush', moves: ['Iron Head'] });
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 10 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
