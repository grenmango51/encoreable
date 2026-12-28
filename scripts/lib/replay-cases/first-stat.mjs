import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The only clue is which stat went up at entry. Neither side has
  // taken a hit or moved yet.
  const game = played('gen9championsnationaldex', [
    [{ species: 'Kleavor', ability: 'Sharpness', evs: { spd: 32 }, moves: ['Protect'] }],
    [{ species: 'Genesect', ability: 'Download', evs: { atk: 32 }, moves: ['Shift Gear'], shiny: true }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  assert(game.observed.includes('|-boost|p2a: Genesect|atk|1'));
  const sets = readOff(game);
  Object.assign(sets[0][0], { ability: 'Sharpness', moves: ['Protect'], evs: { def: 32 } });
  Object.assign(sets[1][0], { ability: 'Download', moves: ['Shift Gear'] });
  const { built, work } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify([built.report.diffs, work]));
};
