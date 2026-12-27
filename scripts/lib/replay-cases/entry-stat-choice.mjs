import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The announcement compares the opponent's stats before either side
  // has dealt damage. Neither move in this game ever deals any.
  const game = played('gen9nationaldex', [
    [{ species: 'Porygon-Z', ability: 'Download', moves: ['Agility'] }],
    [{ species: 'Pelipper', ability: 'Drizzle', moves: ['Tailwind'], nature: 'Calm', evs: { hp: 252, spd: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  assert(game.observed.includes('|-boost|p1a: Porygon-Z|atk|1'));
  const sets = readOff(game);
  Object.assign(sets[1][0], { evs: { hp: 252, def: 252 } });
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
