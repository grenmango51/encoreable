import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The target does not report the flinch until another Pokémon has moved.
  const game = played('gen9doublesou', [
    [{ species: 'Copperajah', ability: 'Heavy Metal', moves: ['Iron Head'], item: 'Air Balloon', teraType: 'Steel', evs: { atk: 252, spe: 4 } },
      { species: 'Hatterene', ability: 'Healer', moves: ['Calm Mind'] }],
    [{ species: 'Snom', ability: 'Ice Scales', moves: ['Icy Wind'], item: 'Focus Sash', nature: 'Relaxed', ivs: { def: 0, hp: 0, spe: 0 }, evs: { hp: 4 } },
      { species: 'Torkoal', ability: 'White Smoke', moves: ['Curse'] }],
  ], ['team 12', 'team 12'], [['move 1 1 terastallize, move 1', 'move 1, move 1']], 0);
  assert(game.observed.includes('|cant|p2a: Snom|flinch'));
  const sets = readOff(game);
  sets[0][0].ability = 'Sheer Force';
  sets[1][0].ability = 'Shield Dust';
  sets[1][1].ability = 'White Smoke';
  sets[1][0].moves = ['Icy Wind'];
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
