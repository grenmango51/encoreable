import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The faster opponent can require a replacement item as well.
  for (const item of ['', 'Choice Scarf']) {
    const game = played('gen9nationaldex', [
      [{ species: 'Dracozolt', ability: 'Hustle', item, evs: { spe: 252 }, moves: ['Dragon Claw'] }],
      [{ species: 'Tyranitar', ability: 'Sand Stream', item, nature: 'Jolly', evs: { spe: 252 }, moves: ['Dragon Dance'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0, '1,2,3,2');
    assert(game.observed.some(l => l.endsWith('|[miss]')));
    const sets = [readOff(game)[0], game.sets[1]];
    Object.assign(sets[0][0], { ability: 'Sand Rush', item: 'Life Orb', evs: { hp: 4, atk: 252, spe: item ? 252 : 4 } });
    const result = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 10 });
    assert(result.built.report.complete, JSON.stringify(result.built.report.diffs));
  }
};
