import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Dragon Tail lets the attack land, but hides the flinch behind
  // the knockout. A different Speed is needed with the real priority.
  const game = played('gen9doublesou', [
    [{ species: 'Maushold', ability: 'Technician', nature: 'Adamant', item: "King's Rock", moves: ['Bullet Seed'], evs: { atk: 252, spe: 252 } },
     { species: 'Incineroar', ability: 'Blaze', moves: ['Knock Off'] }],
    [{ species: 'Dragapult', ability: 'Clear Body', nature: 'Adamant', item: 'Chesto Berry', moves: ['Dragon Darts'], evs: { atk: 252, hp: 252 } },
     { species: 'Torkoal', ability: 'White Smoke', moves: ['Curse'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1 1', 'move 1 1, move 1']], 0, '1,2,3,5');
  assert(game.observed.includes('|cant|p2a: Dragapult|flinch'));
  const sets = readOff(game);
  sets.forEach((team, s) => team.forEach((x, i) => Object.assign(x, game.sets[s][i])));
  sets[0][0].item = 'Wide Lens';
  sets[1][0].moves = ['Dragon Darts', 'Dragon Tail'];
  sets[1][0].boxes.standIns = ['Dragon Tail'];
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
