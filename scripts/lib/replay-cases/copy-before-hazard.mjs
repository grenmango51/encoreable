import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // A guessed ability on the pivot's replacement speaks first.
  // Removing it exposes another wrong guess on the incoming foe.
  const game = played('gen9nationaldex', [
    [{ species: 'Pikachu', level: 5, ability: 'Static', moves: ['Growl'] },
      { species: 'Swellow', ability: 'Scrappy', item: 'Heavy-Duty Boots', moves: ['Protect'] }],
    [{ species: 'Forretress', ability: 'Sturdy', moves: ['Stealth Rock', 'Volt Switch'] },
      { species: 'Gardevoir', ability: 'Synchronize', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 1', 'move 1'], ['move 1', 'move 2'], ['', 'switch 2'], ['switch 2', '']], 0);
  const sets = readOff(game);
  sets[0][1].item = '';
  sets[1][1].ability = 'Trace';
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 18 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
