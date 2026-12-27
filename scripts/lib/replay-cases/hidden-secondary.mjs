import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Landorus', ability: 'Sand Force', item: 'Air Balloon', teraType: 'Rock', moves: ['Rock Tomb', 'Swords Dance'], evs: { atk: 252 } },
      { species: 'Grimmsnarl', ability: 'Prankster', moves: ['Bulk Up'] }],
    [{ species: 'Dragapult', ability: 'Infiltrator', moves: ['Dragon Dance'], teraType: 'Ice', evs: { spe: 4 }, item: 'Focus Sash' },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [['move 2, move 1', 'move 1, move 1'], ['move 1 1 terastallize, move 1', 'move 1 terastallize, move 1']], 0);
  assert(game.observed.includes('|-unboost|p2a: Dragapult|spe|1'));
  assert(game.observed.includes('|-enditem|p2a: Dragapult|Focus Sash'));
  // Either guess alone can silently suppress the drop.
  const sets = readOff(game);
  sets[0][0].ability = 'Sheer Force';
  sets[1][0].ability = 'Clear Body';
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
