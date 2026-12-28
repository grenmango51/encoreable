import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Neither ability changes the hit alone. The partner leaves
  // before the second hit, so only the first hit benefits.
  const game = played('gen9doublesou', [
    [{ species: 'Ampharos', ability: 'Plus', item: 'Air Balloon', nature: 'Modest', evs: { spa: 252 }, moves: ['Thunderbolt'] },
      { species: 'Toxtricity-Low-Key', ability: 'Minus', moves: ['Protect'] },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
    [{ species: 'Slowking-Galar', ability: 'Regenerator', evs: { hp: 252 }, moves: ['Iron Defense'] },
      { species: 'Corviknight', ability: 'Pressure', moves: ['Hone Claws'] }],
  ], ['team 123', 'team 12'], [['move 1 1, move 1', 'move 1, move 1'], ['move 1 1, switch 3', 'move 1, move 1']], 0, '1,2,3,4');
  const [ours] = readOff(game);
  Object.assign(ours[0], game.sets[0][0], { ability: 'Static' });
  Object.assign(ours[1], game.sets[0][1], { ability: 'Punk Rock' });
  const { built } = await searchReplay({ ...game, battleDate: '2025-07-28', sets: [ours, game.sets[1]],
    known: [false, true], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
