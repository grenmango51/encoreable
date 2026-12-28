import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The target stays disguised. A guessed priority ability produces
  // an immunity, and losing it lets the guessed item reverse the order.
  const game = played('gen9ou', [
    [{ species: 'Zoroark', ability: 'Illusion', moves: ['Nasty Plot'], evs: { spe: 252 }, nature: 'Timid' },
      { species: 'Scizor', ability: 'Technician', moves: ['Swords Dance'] }],
    [{ species: 'Grafaiai', ability: 'Unburden', nature: 'Timid', moves: ['Parting Shot'], evs: { spe: 252 } },
      { species: 'Ceruledge', ability: 'Weak Armor', moves: ['Bulk Up'] }],
  ], ['team 12', 'team 12'], [['move 1', 'move 1'], ['', 'switch 2']], 0);
  assert(game.observed.includes('|-unboost|p1a: Scizor|atk|1'));
  const [, foes] = readOff(game);
  Object.assign(foes[0], { ability: 'Prankster', item: 'Lagging Tail' });
  const result = await searchReplay({ ...game, sets: [game.sets[0], foes], known: [true, false], maxTrials: 20 });
  assert.equal(result.sets[1][0].item, '');
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
