import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Primeape', item: "King's Rock", ability: 'Vital Spirit', moves: ['Seismic Toss'] },
      { species: 'Slowbro', ability: 'Oblivious', moves: ['Amnesia'] }],
    [{ species: 'Hypno', ability: 'Insomnia', moves: ['Psychic'] },
      { species: 'Torkoal', ability: 'White Smoke', moves: ['Curse'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1 1, move 1']], 0, '9,2,3,4');
  assert(game.observed.includes('|cant|p2a: Hypno|flinch'));
  const sets = readOff(game);
  sets.forEach((team, s) => team.forEach((x, i) => Object.assign(x, game.sets[s][i])));
  sets[0][0].item = '';
  // With the Scarf, Psychic is too early and Trick Room too late.
  // The missing flinch needs both the source's item and a slower target.
  sets[1][0].item = 'Choice Scarf';
  sets[1][0].moves = ['Psychic', 'Trick Room'];
  sets[1][0].boxes.standIns = sets[1][0].moves;
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
