import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Noivern', ability: 'Infiltrator', moves: ['Tailwind'], nature: 'Timid', evs: { spe: 252 } }],
    [{ species: 'Meowscarada', ability: 'Protean', moves: ['Trick'], nature: 'Adamant', evs: { atk: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  assert(game.observed.includes('|move|p2a: Meowscarada|Trick||[still]'));
  const { built } = await searchReplay({ ...game, battleDate: '2024-06-02', sets: readOff(game), known: [false, false], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
