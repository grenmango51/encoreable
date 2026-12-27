import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9ou', [
    [{ species: 'Hatterene', ability: 'Healer', moves: ['Draining Kiss', 'Mystical Fire', 'Light Screen'], nature: 'Bold', evs: { hp: 252, spa: 4 } }],
    [{ species: 'Serperior', ability: 'Overgrow', moves: ['Leech Seed'], evs: { spd: 4 } },
      { species: 'Tinkaton', ability: 'Own Tempo', moves: ['Stealth Rock'], evs: { hp: 24, spd: 252 } }],
  ], ['team 1', 'team 12'], [['move 3', 'move 1'], ['move 2', 'switch 2'], ['move 1', 'move 1']], 0, '1,2,3,18');
  assert(game.observed.includes('|-heal|p2a: Tinkaton|74/100|[silent]'));
  assert(game.observed.includes('|-heal|p1a: Hatterene|83/100|[from] drain|[of] p2a: Tinkaton'));
  // The guessed item and HP can give Tinkaton the right heal while
  // leaving Hatterene at 84% instead of 83% on the next transfer.
  const sets = readOff(game);
  Object.assign(sets[0][0], { ability: 'Healer', item: '', ivs: { hp: 0 }, nature: 'Impish' });
  Object.assign(sets[1][0], { ability: 'Overgrow', item: '' });
  Object.assign(sets[1][1], { ability: 'Own Tempo', item: 'Big Root' });
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 24 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
