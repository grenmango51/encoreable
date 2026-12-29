import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // One sleep announcement comes after both foes, the next before both.
  // Removing the guessed item frees that choice but changes the first hit.
  const game = played('gen9doublesou', [
    [{ species: 'Mudsdale', ability: 'Own Tempo', moves: ['Rock Slide', 'Protect'], evs: { hp: 252, spd: 252 }, nature: 'Careful' },
      { species: 'Slowpoke', ability: 'Own Tempo', moves: ['Amnesia'] }],
    [{ species: 'Breloom', ability: 'Technician', moves: ['Spore', 'Bulk Up'], evs: { spe: 252 }, nature: 'Jolly' },
      { species: 'Tornadus', ability: 'Defiant', moves: ['Dark Pulse', 'Agility'], evs: { spe: 252 }, nature: 'Timid' }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 1, move 1 1'], ['move 2, move 1', 'move 2, move 2']], 0, '1,2,3,7');
  assert.equal(game.observed.filter(l => l === '|cant|p1a: Mudsdale|slp').length, 2);
  const [ours] = readOff(game);
  Object.assign(ours[0], { item: 'Assault Vest', ability: 'Own Tempo', nature: '', evs: { hp: 252, atk: 252 }, moves: ['Rock Slide', 'Body Press'] });
  ours[0].boxes.standIns = ['Body Press'];
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 7 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
