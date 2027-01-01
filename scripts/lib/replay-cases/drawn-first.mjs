import assert from 'node:assert/strict';

// Two as fast as one another use a move of the same priority, and the one drawn second flinches before its own
// shows. Under the choice it made the draw is then wrong, and under any other the turn looks better for a while.
export default async ({ played, searchReplay }) => {
  const fast = { species: 'Incineroar', ability: 'Intimidate', evs: { hp: 252, spe: 4 } };
  for (const seed of ['1,5,6,7', '4,5,6,7', '6,5,6,7']) {
    const game = played('gen9doublesou', [
      [{ species: 'Gengar', ability: 'Cursed Body', moves: ['Perish Song', 'Protect'] }, { ...fast, moves: ['Protect', 'Parting Shot', 'Flare Blitz', 'Fake Out'] }],
      [{ ...fast, moves: ['Fake Out', 'Parting Shot'] }, { species: 'Snorlax', ability: 'Immunity', moves: ['Body Slam', 'Protect'] }],
    ], ['team 12', 'team 12'], [['move 1, move 4 1', 'move 1 2, move 1 1'], ['move 2, move 1', 'move 2 1, move 2']], 0, seed);
    assert(game.observed.includes('|cant|p1b: Incineroar|flinch'));
    for (const sampleSeed of [1, 2, 3, 4]) {
      const { built, work } = await searchReplay({ ...game, known: [true, true], sampleSeed, maxTrials: 2 });
      assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
      assert(work.probes < 60, `${work.probes} plays`);
    }
  }
};
