import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // A single seeded opponent feeds all six teammates in succession.
  const game = played('gen9ou', [
    [{ species: 'Whimsicott', ability: 'Prankster', moves: ['Substitute', 'Leech Seed'] },
     { species: 'Chansey', ability: 'Natural Cure', item: 'Big Root', moves: ['Soft-Boiled'] },
     { species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'] },
     { species: 'Snorlax', ability: 'Thick Fat', moves: ['Protect'] },
     { species: 'Slowbro', ability: 'Oblivious', moves: ['Amnesia'] },
     { species: 'Dondozo', ability: 'Unaware', moves: ['Curse'] }],
    [{ species: 'Copperajah', ability: 'Sheer Force', moves: ['Stealth Rock'] }],
  ], ['team 123456', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1'],
    ...[2, 3, 4, 5, 6].map(i => [`switch ${i}`, 'move 1'])], 0);
  assert.equal(game.observed.filter(l => l.startsWith('|-heal|p1a:')).length, 6);
  // An incorrect item makes the first search try joint HP changes.
  // It must be possible to finish that pass even if the heal won't fit.
  const sets = structuredClone(game.sets);
  for (const set of sets[0]) set.level = 100;
  sets[0][1].item = '';
  const trial = await searchReplay({ ...game, sets, known: [false, false], budgetScale: 0.03 }, null, { pause: true });
  assert(trial.built.report.complete || trial.built.report.diffs[0].turn >= 3);
  const control = await searchReplay({ ...game, known: [false, false] }, null, { pause: true });
  assert(control.built.report.complete);
};
