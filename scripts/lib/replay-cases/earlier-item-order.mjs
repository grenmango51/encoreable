import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay, bench }) => {
  // The guessed Scarf explains who acted before Metagross, but not
  // the damage to its replacement. Specs need a slower Metagross.
  const game = played('gen9championsbssregmd', [
    [{ species: 'Metagross', ability: 'Clear Body', evs: { atk: 32 }, moves: ['Iron Head'], item: 'Metagrossite' },
      { species: 'Baxcalibur', ability: 'Thermal Exchange', evs: { atk: 32 }, moves: ['Glaive Rush'] }, ...bench],
    [{ species: 'Hydreigon', ability: 'Levitate', item: 'Choice Specs', evs: { spa: 32, spe: 32 }, nature: 'Modest', moves: ['Dark Pulse'] },
      ...bench, { species: 'Slowking', ability: 'Oblivious', evs: { hp: 32 }, moves: ['Slack Off'] }],
  ], ['team 123', 'team 123'], [
    ['move 1 mega', 'move 1'], ['switch 2', 'pass'], ['move 1', 'move 1'],
  ], 0);
  const sets = readOff(game);
  sets[1][0].item = 'Choice Scarf';
  const result = await searchReplay({ ...game, battleDate: '2026-12-19', sets, known: [false, false] },
    null, { opening: 20, pause: true });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs));
};
