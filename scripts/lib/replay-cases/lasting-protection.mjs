import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A guessed cloak also prevents the flinch, but costs the last turn
  // of the screen. The ability lets the holder keep its duration item.
  const game = played('gen9doublesou', [
    [{ species: 'Umbreon', ability: 'Inner Focus', item: 'Light Clay', moves: ['Reflect', 'Calm Mind'] },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
    [{ species: 'Meowth', ability: 'Technician', moves: ['Fake Out', 'Nasty Plot'] },
      { species: 'Dusclops', ability: 'Pressure', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 1, move 1'],
    ...Array(4).fill(['move 2, move 1', 'move 2, move 1'])], 0);
  const holder = game.sets[0][0];
  holder.boxes = readOff(game)[0][0].boxes;
  holder.ability = 'Synchronize';
  const { built, sets } = await searchReplay({ ...game, known: [false, true], maxTrials: 3 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert.equal(sets[0][0].item, 'Light Clay');
  assert.equal(sets[0][0].ability, 'Inner Focus');
};
