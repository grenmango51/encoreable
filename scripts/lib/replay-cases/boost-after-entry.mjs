import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Magic Guard explains the silent entry but not the boosted hit.
  // Removing it alone brings the entry damage back.
  const game = played('gen9ou', [
    [{ species: 'Glimmora', ability: 'Toxic Debris', moves: ['Stealth Rock'] },
      { species: 'Cresselia', ability: 'Levitate', moves: ['Calm Mind', 'Stored Power'] }],
    [{ species: 'Dragonite', ability: 'Multiscale', moves: ['Dragon Dance'] },
      { species: 'Clefable', ability: 'Unaware', item: 'Heavy-Duty Boots', moves: ['Cosmic Power', 'Stealth Rock'], evs: { hp: 252 } }],
  ], ['team 12', 'team 12'], [['move 1', 'move 1'], ['switch 2', 'switch 2'], ['move 1', 'move 2'],
    ['move 1', 'move 2'], ['move 1', 'move 2'], ['move 2', 'move 1']], 1, '1,2,3,7');
  const sets = [game.sets[0], readOff(game)[1]];
  Object.assign(sets[1][1], { ability: 'Magic Guard', item: 'Leftovers' });
  const result = await searchReplay({ ...game, sets, known: [true, false], maxTrials: 4 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs));
  assert.equal(result.sets[1][1].ability, 'Unaware');
  assert.equal(result.sets[1][1].item, 'Heavy-Duty Boots');
};
