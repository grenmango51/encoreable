import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Kartana', ability: 'Beast Boost', nature: 'Timid', evs: { spe: 252, hp: 252 },
      ivs: { atk: 19 }, moves: ['Sacred Sword'] }],
    [{ species: 'Weavile', ability: 'Pressure', nature: 'Jolly', evs: { spe: 252, atk: 252 }, moves: ['Swords Dance'] },
      { species: 'Magikarp', ability: 'Swift Swim', moves: ['Splash'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1']], 0);
  assert(game.observed.includes('|-boost|p1a: Kartana|spe|1'));
  const sets = [readOff(game)[0], game.sets[1]];
  Object.assign(sets[0][0], { nature: '', item: 'Choice Scarf', evs: { atk: 252, hp: 252, spe: 0 } });
  // A prior order can have spent the Speed IV too. The new
  // spread must recover it and give up the guessed item.
  for (const spe of [31, 0]) {
    sets[0][0].ivs = { ...sets[0][0].ivs, spe };
    const { built } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 6 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
