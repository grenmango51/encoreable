import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Redirection can hide the chosen slot for two turns or draw
  // a later hit away from the slot already shown.
  const redirect = 'move 1, move 1', leave = 'move 2, move 1';
  const game = last => played('gen9doublesou', [
    [{ species: 'Clefairy', ability: 'Friend Guard', moves: ['Follow Me', 'Calm Mind'] },
     { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
    [{ species: 'Minior', ability: 'Shields Down', moves: ['Rollout'] },
     { species: 'Registeel', ability: 'Clear Body', moves: ['Iron Defense'] }],
  ], ['team 12', 'team 12'], [
    [last ? leave : redirect, 'move 1 2, move 1'],
    [redirect, 'move 1, move 1'],
    [last ? redirect : leave, 'move 1, move 1'],
  ], 0);
  for (const last of [false, true]) {
    const battle = game(last);
    const hits = battle.observed.filter(l => l.startsWith('|move|p2a: Minior|')).map(l => l.split('|')[4]);
    const a = 'p1a: Clefairy', b = 'p1b: Slowbro';
    assert.deepEqual(hits, last ? [b, a, a] : [a, a, b]);
    const { built, work } = await searchReplay({ ...battle, known: [true, true], maxTrials: 1 });
    assert(built.report.complete, JSON.stringify([built.report.diffs[0], work]));
  }
};
