import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Both traps end in a knockout. Only one needed the larger share.
  const mon = (species, ability, move, item = '', level = 100) =>
    ({ species, ability, moves: [move], item, level, evs: { atk: 252, spe: 252 } });
  for (const [level, item] of [[82, 'Binding Band'], [81, '']]) {
    const game = played('gen9doublesou', [
      [mon('Regirock', 'Clear Body', 'Sand Tomb', item), mon('Dragapult', 'Clear Body', 'Dragon Claw')],
      [mon('Farigiraf', 'Armor Tail', 'Trick Room', '', level), mon('Cleffa', 'Cute Charm', 'Protect')],
    ], ['team 12', 'team 12'], [['move 1 1, move 1 1', 'move 1, move 1']], 0, '1,2,3,2');
    assert(game.observed.some(l => l.includes('|0 fnt|[from] move: Sand Tomb|[partiallytrapped]')));
    const guess = readOff(game)[0][0];
    assert.equal(guess.boxes.item, 'assumed');
    assert.equal(guess.boxes.assumedItem || '', item);
    if (!item) continue;
    const sets = structuredClone(game.sets);
    Object.assign(sets[0][0], { item: guess.item, boxes: guess.boxes });
    const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 3 });
    assert(built.report.complete);
  }
};
