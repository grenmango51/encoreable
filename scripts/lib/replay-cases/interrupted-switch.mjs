import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Slaking', ability: 'Truant', moves: ['Pursuit', 'Slack Off'] }],
    [{ species: 'Alakazam', ability: 'Synchronize', moves: ['Calm Mind'] },
     { species: 'Mew', ability: 'Synchronize', moves: ['Calm Mind'] },
     { species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
  ], ['team 1', 'team 123'], [['move 1', 'switch 2'], ['auto', 'switch 2'], ['move 2', 'switch 3']], 0);
  assert(game.observed.includes('|cant|p1a: Slaking|ability: Truant'));
  const sets = readOff(game);
  sets[0][0].item = 'Choice Band';
  const { built } = await searchReplay({ ...game, sets, known: [false, false] }, null, { opening: 16, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
