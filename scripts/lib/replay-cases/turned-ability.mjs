import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A category change can fit the second hit only if the first
  // no longer sets off the defender's guessed ability.
  const game = played('gen9ou@@@+move:terablast', [
    [{ species: 'Landorus-Therian', gender: 'M', ability: 'Intimidate', teraType: 'Flying', nature: 'Jolly',
      moves: ['Tera Blast'], evs: { atk: 252, spe: 252 } }],
    [{ species: 'Mandibuzz', gender: 'F', ability: 'Overcoat', nature: 'Careful',
      moves: ['Feather Dance', 'Roost'], evs: { hp: 248, spd: 252, def: 8 } }],
  ], ['team 1', 'team 1'], [['move 1 terastallize', 'move 1'], ['move 1', 'move 2']], 0, '1,2,3,3');
  const sets = readOff(game);
  sets[0][0].item = 'Choice Scarf';
  Object.assign(sets[1][0], { ability: 'Weak Armor', item: '' });
  const { built, work } = await searchReplay({ ...game, sets, known: [false, false] }, null, { pause: true, opening: 14 });
  assert(built.report.complete, JSON.stringify([built.report.diffs[0], work]));
};
