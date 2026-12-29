import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Kartana', ability: 'Beast Boost', nature: 'Timid', evs: { def: 156, spe: 252 },
      ivs: { atk: 19 }, moves: ['Sacred Sword'] }],
    [{ species: 'Weavile', ability: 'Pressure', nature: 'Jolly', evs: { atk: 252, spe: 252 }, moves: ['Ice Shard', 'Triple Axel'] },
      { species: 'Magikarp', ability: 'Swift Swim', moves: ['Splash'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 2']], -1);
  assert.equal(game.observed.filter(line => line.startsWith('|-damage|p1a: Kartana|')).length, 3);
  assert(game.observed.includes('|-boost|p1a: Kartana|spe|1'));
  const sets = [readOff(game)[0], game.sets[1]];
  Object.assign(sets[0][0], { nature: '', item: 'Choice Scarf' });
  const { built } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 60 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));

  // The guessed best stat has already reached its cap. Even the
  // ability line goes missing, leaving the next line as the clue.
  const capped = played('gen9nationaldex', [
    [{ species: 'Kartana', ability: 'Beast Boost', nature: 'Timid', evs: { def: 156, spe: 252 },
      ivs: { atk: 19 }, moves: ['Swords Dance', 'Leaf Blade'] }],
    [{ species: 'Magikarp', gender: 'F', ability: 'Swift Swim', moves: ['Splash'] },
      { species: 'Snorlax', gender: 'M', ability: 'Immunity', moves: ['Rest'] }],
  ], ['team 1', 'team 12'], [1, 1, 1, 2].map(n => ['move ' + n, 'move 1']), 0);
  assert(capped.observed.includes('|-boost|p1a: Kartana|spe|1'));
  const [ours] = readOff(capped);
  Object.assign(ours[0], { nature: '', item: '' });
  const trial = { ...capped, sets: [ours, capped.sets[1]], known: [false, true] };
  const initial = await searchReplay({ ...trial, maxTrials: 1 });
  assert.equal(initial.built.report.diffs[0].actual, '|upkeep');
  const fixed = await searchReplay({ ...trial, maxTrials: 2 });
  assert(fixed.built.report.complete, JSON.stringify(fixed.built.report.diffs[0]));
};
