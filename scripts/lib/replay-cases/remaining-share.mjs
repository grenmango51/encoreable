import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Gyarados drops to 1% in both trials. The share of its lost HP
  // distinguishes its maxima, even when it eats a Berry first.
  for (const [hp, item] of [[4, ''], [184, 'Sitrus Berry'], [244, '']]) {
    const game = played('gen9doublesou', [
      [{ species: 'Toxapex', ability: 'Regenerator', moves: ['Haze'] },
        { species: 'Donphan', ability: 'Sturdy', item: 'Shell Bell', level: 25, moves: ['Endeavor'], evs: { hp: 252, atk: 4 } }],
      [{ species: 'Gyarados', item, ability: 'Intimidate', moves: ['Protect', 'Waterfall'], evs: { hp, atk: 252 } },
        { species: 'Slowbro', ability: 'Own Tempo', moves: ['Amnesia'], evs: { hp: 252, def: 4 } }],
    ], ['team 12', 'team 12'], [['move 1, move 1 2', 'move 1, move 1'], ['move 1, move 1 1', 'move 2 2, move 1'],
      ['move 1, move 1 2', 'move 1, move 1']], 0);
    for (const set of game.sets.flat()) set.level ??= 100;
    assert(game.observed.includes('|-damage|p2a: Gyarados|1/100'));
    const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 3 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
