import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The target did queue an attack. Its known attack would go
  // before the knockout, and its slower known move fails the check.
  const game = played('gen9doublesou', [
    [{ species: 'Kingambit', ability: 'Defiant', moves: ['Sucker Punch', 'Swords Dance', 'Iron Head'], evs: { atk: 252 } },
     { species: 'Dondozo', ability: 'Unaware', moves: ['Curse'] }],
    [{ species: 'Raging Bolt', ability: 'Protosynthesis', moves: ['Thunderclap'], evs: { spe: 252 } },
     { species: 'Charizard', ability: 'Blaze', moves: ['Flamethrower'], evs: { spa: 252, spe: 252 } }],
  ], ['team 12', 'team 12'], [['move 3 1, move 1', 'move 1 1, move 1 1']], 0);
  assert(game.observed.includes('|faint|p1a: Kingambit'));
  assert(!game.observed.some(l => l.startsWith('|move|p1a: Kingambit|')));
  const target = game.sets[0][0];
  target.moves = ['Sucker Punch', 'Swords Dance', 'Quick Guard'];
  target.boxes = { standIns: ['Quick Guard'] };
  const { built } = await searchReplay({ ...game, known: [false, true], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
