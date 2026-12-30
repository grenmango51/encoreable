import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // A transfer between two hits can already agree at a nearby
  // investment. Moving to the far end disturbs the next hit.
  const game = played('gen9doublesou', [
    [{ species: 'Bronzong', ability: 'Levitate', moves: ['Charge Beam', 'Flash Cannon'], evs: { hp: 120 } },
     { species: 'Arboliva', ability: 'Harvest', moves: ['Leech Seed', 'Protect'], evs: { hp: 128, def: 120 } }],
    [{ species: 'Bronzong', ability: 'Heatproof', item: 'Leftovers', moves: ['Psyshock', 'Rain Dance'], evs: { spa: 4 } },
     { species: 'Dedenne', ability: 'Pickup', moves: ['Eerie Impulse', 'Rain Dance'], evs: { hp: 252 } }],
  ], ['team 12', 'team 12'], [
    ['move 2 1, move 1 1', 'move 1 2, move 2'],
    ['move 1 1, move 2', 'move 2, move 2'],
    ['move 2 1, move 1 2', 'move 1 2, move 2'],
  ], 0, '1,2,3,1110');
  game.sets[0][0].evs.spa = 252;
  const { built } = await searchReplay({ ...game, known: [false, true], maxTrials: 18 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
