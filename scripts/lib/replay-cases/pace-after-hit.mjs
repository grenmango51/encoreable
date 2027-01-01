import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Basculegion-F', ability: 'Swift Swim', nature: 'Timid', evs: { spa: 252 }, item: 'Ring Target', moves: ['Water Pulse'] },
      { species: 'Pelipper', ability: 'Drizzle', moves: ['Protect'] },
      { species: 'Slowpoke', ability: 'Regenerator', moves: ['Amnesia'] }],
    [{ species: 'Azelf', ability: 'Levitate', item: 'Normal Gem', moves: ['Explosion'], nature: 'Adamant', evs: { spe: 32, atk: 252 }, teraType: 'Normal' },
      { species: 'Dondozo', ability: 'Unaware', moves: ['Curse'] },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
  ], ['team 123', 'team 123'], [
    ['move 1 2, move 1', 'move 1 terastallize, move 1'],
    ['switch 3, pass', 'switch 3, pass'],
  ], 0);
  assert(game.observed.includes('|-damage|p2b: Dondozo|81/100'));
  assert.deepEqual(game.observed.filter(l => l.startsWith('|switch|')).slice(-2).map(l => l.split('|')[2]),
    ['p2a: Slowbro', 'p1a: Slowpoke']);
  // Adaptability fits the hit but leaves the replacements reversed.
  // Swift Swim also needs a different Special Attack for that hit.
  Object.assign(game.sets[0][0], { ability: 'Adaptability', boxes: { ability: 'assumed' } });
  const { built } = await searchReplay({ ...game, known: [false, true], maxTrials: 14, maxProbes: 20 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
