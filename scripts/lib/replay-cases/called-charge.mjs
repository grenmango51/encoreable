import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const turn = ['move 1, move 1', 'move 1, move 1'];
  const game = played('gen9doublesou', [
    [{ species: 'Dragonite', ability: 'Inner Focus', moves: ['Metronome'], nature: 'Jolly', evs: { spe: 252 } },
      { species: 'Garchomp', ability: 'Rough Skin', moves: ['Swords Dance'] }],
    [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] },
      { species: 'Torkoal', ability: 'White Smoke', moves: ['Iron Defense'] }],
  ], ['team 12', 'team 12'], [turn, turn], 0, '2,2,3,4');
  assert(game.observed.includes('|move|p1a: Dragonite|Solar Beam||[from] move: Metronome|[still]'));
  assert(game.observed.includes('|move|p1a: Dragonite|Solar Beam|p2a: Slowbro|[from] lockedmove'));
  const { built } = await searchReplay({ ...game, known: [true, true], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
