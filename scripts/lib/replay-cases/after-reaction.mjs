import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const evs = { hp: 252, spa: 252, spe: 6 };
  const game = played('gen9doublesou', [
    [{ species: 'Raichu', ability: 'Static', moves: ['Helping Hand'], evs },
      { species: 'Gengar', ability: 'Cursed Body', moves: ['Sludge Wave'], evs }],
    [{ species: 'Milotic', ability: 'Marvel Scale', moves: ['Scald'], evs },
      { species: 'Slowking', ability: 'Oblivious', moves: ['Helping Hand'], evs }],
  ], ['team 12', 'team 12'], [['move 1 -2, move 1', 'move 1 2, move 1 -1']], 0);
  assert(!game.observed.some(l => l.includes('|Disable|') || l.includes('|brn')));
  // The guessed heal is behind a burn and a Disable, or just a Disable.
  // Removing the extra effects still leaves the very same line wrong.
  for (const sampleSeed of [2, 3]) {
    const sets = readOff(game);
    sets[1][0].item = '';
    sets[1][1].item = 'Leftovers';
    const { built } = await searchReplay({ ...game, sets, known: [false, false], sampleSeed, maxTrials: 2 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
