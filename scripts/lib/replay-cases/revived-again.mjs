// A revival that is used again in the same turn (Instruct) asks once more whom to bring back.
import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Electrode', ability: 'Static', moves: ['Explosion'] }, { species: 'Weezing', ability: 'Levitate', moves: ['Explosion'] },
      { species: 'Rabsca', ability: 'Synchronize', item: 'Leppa Berry', evs: { spe: 252 }, moves: ['Revival Blessing'] }, { species: 'Oranguru', ability: 'Inner Focus', evs: { hp: 252 }, moves: ['Instruct'] }],
    [{ species: 'Gholdengo', ability: 'Good as Gold', moves: ['Nasty Plot'] }, { species: 'Dusknoir', ability: 'Pressure', moves: ['Calm Mind'] }],
  ], ['team 1234', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['switch 3, switch 4', ''], ['move 1, move 1 -1', 'move 1, move 1'], ['switch 3, pass', ''], ['switch 4, pass', '']], 0, '1,2,3,4');
  assert.equal(game.observed.filter(line => line.endsWith('|[from] move: Revival Blessing')).length, 2);
  const { built } = await searchReplay({ ...game, sets: readOff(game), known: [false, false], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  // So does one a Z-Crystal powers, under the name it then has.
  const powered = played('gen9nationaldex', [
    [{ species: 'Electrode', ability: 'Static', moves: ['Explosion'] }, { species: 'Pawmot', ability: 'Volt Absorb', item: 'Normalium Z', moves: ['Revival Blessing'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['switch 2', ''], ['move 1 zmove', 'move 1'], ['switch 2', '']], 0);
  assert(powered.observed.some(line => line.includes('|Z-Revival Blessing|')) && powered.observed.some(line => line.endsWith('|[from] move: Revival Blessing')), powered.observed.join('\n'));
  const again = await searchReplay({ ...powered, known: [true, true], maxTrials: 1 });
  assert(again.built.report.complete, JSON.stringify(again.built.report.diffs[0]));
};
