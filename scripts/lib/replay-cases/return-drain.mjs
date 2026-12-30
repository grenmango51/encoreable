import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Re-entry matches at 39%. Its first tick distinguishes 32% from
  // 33%. Even after draining to 84%, a later tick can expose a wrong
  // pair of maxima (34% instead of 35%).
  const game = played('gen9nationaldex', [
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Toxic', 'Calm Mind'] },
      { species: 'Kartana', ability: 'Beast Boost', evs: { hp: 160 }, moves: ['Swords Dance'] }],
    [{ species: 'Ceruledge', ability: 'Flash Fire', evs: { atk: 252 }, moves: ['Swords Dance', 'Bitter Blade'] },
      { species: 'Mew', ability: 'Synchronize', moves: ['Nasty Plot'] }],
  ], ['team 12', 'team 12'], [
    ['move 1', 'move 1'], ['move 2', 'move 1'], ['move 2', 'move 1'], ['move 2', 'move 1'],
    ['move 2', 'switch 2'], ['switch 2', 'switch 2'], ['move 1', 'move 2'], ['switch 2', ''],
    ['move 2', 'switch 2'], ['move 2', 'switch 2'], ['move 2', 'move 1'], ['move 2', 'move 1'], ['move 2', 'move 1'],
  ], 0, '1,2,3,1');
  const sets = readOff(game);
  for (const [s, team] of sets.entries()) for (const [i, set] of team.entries()) {
    const { item, ability, nature, moves } = game.sets[s][i];
    Object.assign(set, { item, ability, nature, moves });
  }
  assert(game.observed.some(l => l.includes('Ceruledge|35/100 tox')));
  const { built } = await searchReplay({ ...game, sets, known: [false, false] }, null, { opening: 52, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
