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

  // The damage item can mimic both hits but ends the screen early.
  // Restoring the extender needs both rolls at another Special Defence.
  const powered = played('gen9ou', [
    [{ species: 'Clefable', ability: 'Magic Guard', item: 'Light Clay', moves: ['Light Screen', 'Moonblast', 'Calm Mind'],
      evs: { hp: 252, spa: 252 } }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Defense Curl'], ivs: { spd: 0 }, evs: { hp: 252, def: 252 } }],
  ], ['team 1', 'team 1'], [1, 2, 2, 3, 3].map(i => ['move ' + i, 'move 1']), 0, '1,2,3,1');
  for (const set of powered.sets.flat()) set.level = 100;
  const [[attacker], [target]] = powered.sets;
  Object.assign(attacker, { item: 'Wise Glasses', boxes: readOff(powered)[0][0].boxes });
  target.ivs.spd = 31;
  const start = await searchReplay({ ...powered, known: [false, false] }, null, { opening: 1 });
  assert.match(start.built.report.diffs[0].actual, /^\|-sideend\|/);
  const fixed = await start.more(() => true);
  assert(fixed.built.report.complete, JSON.stringify(fixed.built.report.diffs[0]));
  assert.equal(fixed.sets[0][0].item, 'Light Clay');
  assert(fixed.work.rebuilds <= 3, String(fixed.work.rebuilds));

  // The damage item compensates for a guessed ally ability after
  // a switch. Restoring the screen item must preserve both attacks.
  const partner = (species, ability, move = 'Calm Mind') => ({
    species, ability, moves: ['Protect', move], evs: { hp: 252, def: 252, spe: 6 },
  });
  const guarded = played('gen9doublesou', [
    [{ species: 'Clefable', ability: 'Magic Guard', item: 'Light Clay', moves: ['Light Screen', 'Moonblast', 'Ice Beam', 'Calm Mind'],
      evs: { hp: 252, spa: 252, spe: 6 } }, partner('Slowbro', 'Own Tempo')],
    [partner('Blissey', 'Natural Cure', 'Defense Curl'), partner('Slowking', 'Own Tempo'),
      { species: 'Maushold-Four', ability: 'Cheek Pouch', moves: ['Tidy Up'] }],
  ], ['team 12', 'team 123'], [
    ['move 1, move 2', 'move 2, move 2'],
    ['move 2 1, move 2', 'move 2, move 2'],
    ['move 3 1, move 2', 'move 2, switch 3'],
    ...Array(2).fill(['move 4, move 2', 'move 2, move 1']),
  ], 0, '1,2,3,1');
  for (const set of guarded.sets.flat()) set.level = 100;
  Object.assign(guarded.sets[0][0], { item: 'Never-Melt Ice', boxes: readOff(guarded)[0][0].boxes });
  Object.assign(guarded.sets[1][2], { ability: 'Friend Guard', boxes: { ability: 'assumed' } });
  const guessed = await searchReplay({ ...guarded, known: [false, false] }, null, { opening: 1 });
  assert.match(guessed.built.report.diffs[0].actual, /^\|-sideend\|/);
  const repaired = await guessed.more(() => true);
  assert(repaired.built.report.complete);
  assert.equal(repaired.sets[0][0].item, 'Light Clay');
  assert.notEqual(repaired.sets[1][2].ability, 'Friend Guard');
  assert(repaired.work.rebuilds <= 11, String(repaired.work.rebuilds));

  // Both recipients need to take the same two spread attacks
  // without the damage item that would end the screen early.
  const spread = played('gen9doublesou', [
    [{ species: 'Clefable', ability: 'Magic Guard', item: 'Light Clay', moves: ['Light Screen', 'Dazzling Gleam', 'Calm Mind'],
      evs: { hp: 252, spa: 252, spe: 6 } }, partner('Slowbro', 'Own Tempo')],
    [partner('Blissey', 'Natural Cure', 'Defense Curl'), partner('Florges', 'Flower Veil', 'Wish')]
      .map(set => ({ ...set, ivs: { spd: 0 } })),
  ], ['team 12', 'team 12'], [1, 2, 2, 3, 3].map(i => ['move ' + i + ', move 2', 'move 2, move 2']), 0, '1,2,3,2');
  for (const set of spread.sets.flat()) set.level = 100;
  for (const set of spread.sets[1]) set.ivs.spd = 31;
  Object.assign(spread.sets[0][0], { item: 'Wise Glasses', boxes: readOff(spread)[0][0].boxes });
  const early = await searchReplay({ ...spread, known: [false, false] }, null, { opening: 1 });
  assert.match(early.built.report.diffs[0].actual, /^\|-sideend\|/);
  const together = await early.more(() => true);
  assert(together.built.report.complete, JSON.stringify(together.built.report.diffs[0]));
  assert.equal(together.sets[0][0].item, 'Light Clay');
  assert(together.work.rebuilds <= 12, String(together.work.rebuilds));

  // The missing point of recovery can also come from a different
  // maximum. A healing item instead would end this screen early.
  const seeded = played('gen9ou', [
    [{ species: 'Meganium', ability: 'Overgrow', nature: 'Bold', item: 'Light Clay',
      moves: ['Light Screen', 'Substitute', 'Leech Seed', 'Protect'], evs: { hp: 12, def: 252 } }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Defense Curl'], evs: { hp: 252, def: 252 } },
      { species: 'Slowbro', ability: 'Own Tempo', moves: ['Calm Mind'] }],
  ], ['team 1', 'team 12'], [1, 2, 4, 3, 4].map((j, i) => ['move ' + j, i === 4 ? 'switch 2' : 'move 1']), 0, '1,2,3,2');
  for (const set of seeded.sets.flat()) set.level = 100;
  seeded.sets[0][0].boxes = readOff(seeded)[0][0].boxes;
  seeded.sets[0][0].evs.hp = 252;
  const low = await searchReplay({ ...seeded, known: [false, false] }, null, { opening: 1 });
  assert.equal(low.built.report.diffs[0].actual, '|-heal|p1a: Meganium|99/100|[silent]');
  const raised = await low.more(() => true);
  assert(raised.built.report.complete, JSON.stringify(raised.built.report.diffs[0]));
  assert.equal(raised.sets[0][0].item, 'Light Clay');
  assert(raised.work.rebuilds <= 3, String(raised.work.rebuilds));
};
