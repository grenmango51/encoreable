import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Keeping the initial Speed makes Attack lose the comparison.
  // Lowering it too far gives Gengar time to use Substitute.
  const game = played('gen9nationaldex', [
    [{ species: 'Iron Valiant', ability: 'Quark Drive', item: 'Life Orb', nature: 'Jolly', evs: { atk: 252, spe: 228 }, moves: ['Taunt', 'Protect', 'Moonblast'] }],
    [{ species: 'Gengar', ability: 'Cursed Body', nature: 'Timid', evs: { spe: 252 }, moves: ['Substitute'] },
      { species: 'Tapu Koko', ability: 'Electric Surge', evs: { hp: 4 }, moves: ['Thunderbolt'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 2', 'switch 2']], 0);
  assert(game.observed.some(l => l.endsWith('|quarkdriveatk')), game.observed.join('\n'));
  const [ours] = readOff(game);
  ours[0].moves = game.sets[0][0].moves;
  const result = await searchReplay({ ...game, sets: [ours, game.sets[1]], battleDate: '2026-03-23',
    known: [false, true], maxTrials: 12 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
