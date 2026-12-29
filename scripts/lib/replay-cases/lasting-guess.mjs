import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const screen = (item, turns) => played('gen9doublesou', [
    [{ species: 'Clefable', ability: 'Magic Guard', item, moves: ['Reflect', 'Calm Mind'] },
      { species: 'Slowbro', ability: 'Own Tempo', moves: ['Calm Mind'] }],
    [{ species: 'Slowking', ability: 'Own Tempo', moves: ['Calm Mind'] },
      { species: 'Dusclops', ability: 'Pressure', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], Array.from({ length: turns }, (_, i) =>
    [i ? 'move 2, move 1' : 'move 1, move 1', 'move 1, move 1']), 0);
  const game = screen('Light Clay', 5), sets = readOff(game);
  assert(!game.observed.some(l => l.startsWith('|-sideend|')));
  assert.equal(sets[0][0].boxes.item, 'assumed');
  assert.equal(sets[0][0].item, 'Light Clay');
  for (const other of [screen('Light Clay', 4), screen('', 6)]) {
    assert(!readOff(other)[0][0].boxes.assumedItems?.includes('Light Clay'));
  }
  const { built } = await searchReplay({ ...game, sets: [sets[0], game.sets[1]], known: [false, true], maxTrials: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));

  // The guessed empty slot would steal the item. Removing the
  // donor's item instead ends its screen too soon on turn five.
  const swapped = played('gen9ou', [
    [{ species: 'Delphox', ability: 'Magician', item: 'Light Clay', evs: { hp: 252, spa: 252, spe: 4 },
      moves: ['Light Screen', 'Skill Swap', 'Calm Mind'] }],
    [{ species: 'Corviknight', ability: 'Mirror Armor', item: 'Covert Cloak', evs: { hp: 252, atk: 252, spe: 4 },
      moves: ['Iron Defense', 'U-turn'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2'], ...Array(3).fill(['move 3', 'move 1'])], 0);
  for (const set of swapped.sets.flat()) set.level = 100;
  const [[donor], [recipient]] = swapped.sets;
  donor.boxes = readOff(swapped)[0][0].boxes;
  Object.assign(recipient, { item: '', boxes: { item: 'assumed' } });
  const result = await searchReplay({ ...swapped, known: [false, false], maxTrials: 2 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
  assert(result.sets[1][0].item);
};
