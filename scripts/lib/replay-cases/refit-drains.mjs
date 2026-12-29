import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // A low maximum without the item matches the first drain. Adding
  // the item for the knockout changes that earlier heal from 75% to
  // 82% unless the search refits both transfers at one maximum.
  const game = played('gen9ou', [
    [{ species: 'Serperior', ability: 'Contrary', item: 'Big Root', nature: 'Timid',
      moves: ['Reflect', 'Giga Drain'], evs: { hp: 252, spa: 252 } }],
    [{ species: 'Ting-Lu', ability: 'Vessel of Ruin', moves: ['Ruination'], evs: { hp: 252, spd: 252 } },
      { species: 'Clodsire', ability: 'Water Absorb', level: 25, moves: ['Spikes'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 2', 'move 1'], ['move 2', 'switch 2']], 0, '5,2,3,1');
  Object.assign(game.sets[0][0], { item: '', level: 100, ivs: { hp: 15 }, boxes: { item: 'assumed' } });
  const { built } = await searchReplay({ ...game, battleDate: '2026-03-15', known: [false, true], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
