import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The only hit before the stop came from the other active ally.
  const game = played('gen9doublesou', [
    [{ species: 'Primeape', item: "King's Rock", ability: 'Vital Spirit', moves: ['Seismic Toss'] },
     { species: 'Hypno', ability: 'Insomnia', moves: ['Psychic'] }],
    [{ species: 'Slowbro', ability: 'Oblivious', moves: ['Amnesia'] },
     { species: 'Torkoal', ability: 'White Smoke', moves: ['Curse'] }],
  ], ['team 12', 'team 12'], [['move 1 -2, move 1 1', 'move 1, move 1']], 0, '9,2,3,4');
  assert(game.observed.includes('|cant|p1b: Hypno|flinch'));
  const [ours] = readOff(game);
  ours.forEach((set, i) => Object.assign(set, game.sets[0][i]));
  ours[0].item = '';
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
