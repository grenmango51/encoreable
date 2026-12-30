import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The first donor's contribution barely moves the display.
  // On turn two the larger transfer must still leave room for it.
  const game = played('gen9doublesou', [
    [{ species: 'Vileplume', ability: 'Chlorophyll', moves: ['Leech Seed'], evs: { hp: 148, spd: 252 }, nature: 'Calm' },
     { species: 'Maushold', ability: 'Friend Guard', moves: ['Super Fang', 'Protect'] }],
    [{ species: 'Porygon2', level: 5, ability: 'Download', moves: ['Agility'] },
     { species: 'Umbreon', ability: 'Synchronize', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1 -1', 'move 1, move 1'],
    ['move 1 2, move 2', 'move 1, move 1']], 0, '1,2,3,7');
  assert.deepEqual(game.observed.filter(l => l.startsWith('|-heal|p1a:')).map(l => l.split('|')[3]),
    ['51/100', '66/100', '67/100']);
  for (const set of game.sets[0]) set.level = 100;
  game.sets[0][0].evs.hp = 252;
  const { built } = await searchReplay({ ...game, known: [false, true], maxTrials: 2 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
