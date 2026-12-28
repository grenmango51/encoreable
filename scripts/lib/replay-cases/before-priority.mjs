import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Dragapult', ability: 'Infiltrator', evs: { spe: 252 }, moves: ['Dragon Dance', 'Sucker Punch'] },
     { species: 'Sableye', ability: 'Prankster', moves: ['Protect', 'Disable'] }],
    [{ species: 'Breloom', ability: 'Technician', moves: ['Spore', 'Bulk Up'] },
     { species: 'Chien-Pao', ability: 'Sword of Ruin', moves: ['Swords Dance'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 1, move 1'], ['move 2 2, move 2 1', 'move 2, move 1']], 0, '1,2,3,1');
  assert(game.observed.includes('|cant|p1a: Dragapult|slp'));
  const [ours] = readOff(game);
  Object.assign(ours[0], { moves: ['Dragon Dance', 'Dragon Darts'], nature: 'Jolly', ability: 'Infiltrator' });
  ours[0].boxes.standIns = ['Dragon Darts'];
  ours[1].ability = 'Keen Eye';
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
