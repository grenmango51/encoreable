import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // On the first frozen turn only the unshown ordinary move
  // can be stopped. Scald would thaw its user. The next stop
  // precedes both opponents and needs another priority.
  const game = played('gen9doublesou', [
    [{ species: 'Milotic', evs: { hp: 252, def: 252, spd: 4 }, nature: 'Bold',
       ability: 'Competitive', moves: ['Scald', 'Recover', 'Protect'] },
     { species: 'Torkoal', ability: 'White Smoke', moves: ['Curse'] }],
    [{ species: 'Jolteon', ability: 'Volt Absorb', moves: ['Calm Mind', 'Protect'] },
     { species: 'Weavile', ability: 'Pressure', moves: ['Ice Beam', 'Swords Dance'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 2, move 2'], ['move 2, move 1', 'move 1, move 1 1'],
    ['move 3, move 1', 'move 1, move 2']], 0, '1,2,3,24');
  assert.equal(game.observed.filter(l => l === '|cant|p1a: Milotic|frz').length, 2);
  const [ours] = readOff(game);
  ours.forEach((set, i) => Object.assign(set, game.sets[0][i]));
  ours[0].moves = ['Scald', 'Recover'];
  ours[0].boxes.standIns = ['Recover'];
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
