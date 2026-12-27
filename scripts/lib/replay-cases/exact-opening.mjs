import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The exact maximum needs a lower HP IV, but changing only that
  // IV in an otherwise default set would give the wrong move type.
  const game = played('gen3ou', [
    [{ species: 'Charizard', ability: 'Blaze', moves: ['Dragon Dance', 'Hidden Power Grass'],
      evs: { spa: 252, spe: 252 }, ivs: { hp: 30, spa: 30 } }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'] }],
  ], ['move 1', 'move 1'], [], -1);
  const lead = { ...game.sets[0][0], level: 100, ivs: undefined, nature: '' };
  const sets = game.sets.with(0, [lead]);
  const { built } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs));
};
