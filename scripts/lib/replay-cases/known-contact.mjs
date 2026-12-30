import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The known attacker's contact cost and recovery distinguish rolls
  // that display the same damage on the defender. Its maximum and
  // Defence may both have to move far from the initial guess.
  for (const doubles of [false, true]) {
    const ally = doubles ? [{ species: 'Slowbro', ability: 'Oblivious', moves: ['Amnesia'], evs: { hp: 252 } }] : [];
    const round = move => doubles ? ['move 1 1, move 1', 'move ' + move + ', move 1'] : ['move 1', 'move ' + move];
    const game = played(doubles ? 'gen9doublesou' : 'gen9ou', [
      [{ species: 'Scizor', ability: 'Swarm', item: 'Shell Bell', nature: 'Adamant',
        evs: { hp: 228, atk: 144 }, moves: ['Metal Claw'] }, ...ally],
      [{ species: 'Skarmory', ability: 'Sturdy', item: 'Rocky Helmet', nature: 'Impish',
        evs: { hp: 116, def: 60 }, moves: ['Sandstorm', 'Spikes'] }, ...ally],
    ], doubles ? ['team 12', 'team 12'] : ['team 1', 'team 1'], [1, 1, 2, 1].map(round), 0, '1,2,3,5913');
    for (const set of game.sets.flat()) set.level = 100;
    Object.assign(game.sets[1][0], { evs: { hp: 208, def: 200 }, ivs: { hp: 12 } });
    const { built } = await searchReplay({ ...game, known: [true, false], maxTrials: 32 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
