import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Moving after Silvally in the replacement order still needs
  // Zoroark to act before Mew on the turn its disguise ended.
  const game = played('gen9nationaldex', [
    [{ species: 'Zoroark', ability: 'Illusion', nature: 'Timid', item: 'Darkinium Z', evs: { spe: 60 },
      moves: ['Nasty Plot', 'Sucker Punch'] },
    { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
    [{ species: 'Mew', ability: 'Synchronize', moves: ['Calm Mind'] },
      { species: 'Silvally', ability: 'RKS System', nature: 'Jolly', evs: { spe: 252, atk: 252 },
        moves: ['Explosion'], item: 'Normal Gem' }],
  ], ['team 12', 'team 12'], [
    ['move 1 zmove', 'move 1'], ['move 1', 'switch 2'], ['move 2', 'move 1'], ['switch 2', 'switch 2'],
  ], 0);
  const i = game.observed.findIndex(l => l.startsWith('|replace|'));
  assert(i > 0 && game.observed[i + 2] === '|-zpower|p1a: Zoroark');
  for (const [lead] of game.sets) Object.assign(lead, { nature: 'Timid', evs: { spe: 252 } });
  const { built } = await searchReplay({ ...game, known: [false, false] }, null, { opening: 12, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
