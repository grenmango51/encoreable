import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Both abilities can fit the opening hit, but only one can then flinch.
  const game = played('gen9doublesou', [
    [{ species: 'Jirachi', ability: 'Serene Grace', moves: ['Psychic', 'Iron Head'], evs: { spa: 252, spe: 252 }, nature: 'Rash' },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
    [{ species: 'Dragonite', ability: 'Multiscale', moves: ['Rain Dance'], evs: { hp: 252 }, nature: 'Naughty' },
      { species: 'Slaking', ability: 'Truant', moves: ['Bulk Up'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1'], ['move 2 1, move 1', 'move 1, move 1']], 0, '1,2,3,2');
  assert(game.observed.includes('|cant|p2a: Dragonite|flinch'));
  const sets = readOff(game).map((team, s) => team.map((set, i) => Object.assign(set, game.sets[s][i])));
  sets[0][0].nature = 'Naive';
  Object.assign(sets[1][0], { ability: 'Inner Focus', nature: 'Careful', ivs: {}, evs: { atk: 4, spd: 252 } });
  const { built, work } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify([built.report.diffs[0], work]));
};
