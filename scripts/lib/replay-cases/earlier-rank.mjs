import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Both hits read the same Special Defence. Raising it to fit the
  // second hit forces the earlier attacker to raise Special Attack,
  // then Speed. Its rival still has to act first.
  const game = played('gen9doublesou', [
    [{ species: 'Walking Wake', ability: 'Protosynthesis', item: 'Choice Specs', nature: 'Timid',
      moves: ['Flamethrower'], evs: { spa: 244, spe: 252 } },
      { species: 'Torkoal', ability: 'Drought', nature: 'Careful', moves: ['Flamethrower'],
        ivs: { spa: 0 }, evs: { hp: 252, def: 252 } }],
    [{ species: 'Gengar', ability: 'Cursed Body', item: 'Choice Scarf', nature: 'Timid',
      moves: ['Night Shade'], evs: { spa: 252, spe: 252 } },
      { species: 'Misdreavus', ability: 'Levitate', item: 'Eviolite', nature: 'Calm',
        moves: ['Nasty Plot'], evs: { hp: 252 } }],
  ], ['team 12', 'team 12'], [['move 1 2, move 1 2', 'move 1 2, move 1']], 0, '1,2,3,6');
  const sets = readOff(game);
  for (const [s, i] of [[0, 0], [0, 1], [1, 1]]) {
    sets[s][i].item = game.sets[s][i].item;
    sets[s][i].boxes.item = 'read';
  }
  sets[0][0].ivs = { spa: 1, spe: 10 };
  sets[1][0].item = '';
  const start = await searchReplay({ ...game, sets, known: [false, false] }, null, { opening: 25, pause: true });
  assert.match(start.built.report.diffs[0].expected, /27\/100/);
  const result = await start.more(() => true);
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
  assert(result.work.rebuilds <= 100, String(result.work.rebuilds));
};
