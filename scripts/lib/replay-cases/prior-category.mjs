import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The physical guess fits the first hit but makes the next one
  // too strong even at the lowest Attack. A special hit instead
  // leaves the target free to raise its Defence.
  const game = played('gen9nationaldex@@@!terastalclause', [
    [{ species: 'Zamazenta', ability: 'Dauntless Shield', item: 'Leftovers', nature: 'Jolly',
      moves: ['Crunch', 'Iron Head'], evs: { def: 64, spe: 252 }, ivs: { spd: 8 } }],
    [{ species: 'Veluza', gender: 'F', ability: 'Sharpness', item: 'Sitrus Berry', nature: 'Modest',
      moves: ['Fillet Away', 'Tera Blast'], teraType: 'Fighting', evs: { spa: 252, spe: 252 } },
    { species: 'Enamorus', ability: 'Contrary', nature: 'Timid', moves: ['Superpower'], evs: { spa: 252, hp: 64, def: 88 } },
    { species: 'Furret', gender: 'M', ability: 'Run Away', moves: ['Protect'] }],
  ], ['team 1', 'team 123'], [['move 1', 'move 1'], ['move 1', 'move 2 terastallize'],
    ['pass', 'switch 2'], ['move 2', 'move 1'], ['move 2', 'move 1']], 0, '1,2,3,6');
  const { built, work } = await searchReplay({ ...game, sets: readOff(game), known: [false, false] },
    null, { opening: 20, pause: true });
  assert(built.report.complete, JSON.stringify([built.report.diffs[0], work]));
};
