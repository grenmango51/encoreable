import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Clefairy', ability: 'Friend Guard', moves: ['Calm Mind'] },
      { species: 'Umbreon', ability: 'Synchronize', item: 'Clear Amulet', moves: ['Calm Mind'] }],
    [{ species: 'Keldeo', ability: 'Justified', moves: ['Icy Wind'] },
      { species: 'Rillaboom', ability: 'Grassy Surge', moves: ['Fake Out'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1 2']], 0);
  assert(game.observed.includes('|cant|p1b: Umbreon|flinch'));
  const [ours] = readOff(game);
  Object.assign(ours[0], game.sets[0][0]);
  // Inner Focus hides the flinch. Covert Cloak keeps it hidden
  // even when it also prevents the extra drop from the second hit.
  Object.assign(ours[1], game.sets[0][1], { item: '', ability: 'Inner Focus' });
  const { built } = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
