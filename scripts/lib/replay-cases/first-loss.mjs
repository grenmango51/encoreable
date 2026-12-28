import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Arcanine', ability: 'Intimidate', item: 'Safety Goggles', moves: ['Agility'] },
      { species: 'Garchomp', ability: 'Rough Skin', moves: ['Protect'] }],
    [{ species: 'Tyranitar', ability: 'Sand Stream', moves: ['Protect'] },
      { species: 'Glimmora', ability: 'Toxic Debris', moves: ['Toxic'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1 1']], 0);
  assert(game.observed.some(l => l.startsWith('|-damage|p1a: Arcanine|') && l.endsWith('|[from] psn')));
  const [ours] = readOff(game);
  ours[0].item = '';
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
