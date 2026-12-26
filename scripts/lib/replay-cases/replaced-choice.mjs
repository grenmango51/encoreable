import assert from '../soft-assert.mjs';

// The imposed move masks a choice between the priorities already
// present in the guessed set. Changing Speed alone cannot put it there.
export default async function ({ played, readOff, searchReplay }) {
  const mon = (species, ability, moves) => ({ species, ability, moves });
  const game = played('gen9doublesou', [
    [mon('Indeedee-F', 'Psychic Surge', ['Protect', 'Calm Mind']), mon('Torkoal', 'White Smoke', ['Curse', 'Amnesia'])],
    [mon('Ninetales-Alola', 'Snow Warning', ['Calm Mind', 'Encore']), mon('Dondozo', 'Unaware', ['Curse'])],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['move 2, move 2', 'move 2 1, move 1']], 0);
  const sets = readOff(game);
  assert(!sets[0][0].moves.includes('Calm Mind'));
  const { built, work } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 10 });
  assert(built.report.complete && work.rebuilds <= 10);
}
