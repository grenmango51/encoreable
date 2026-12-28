import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';

// A nickname that was legal before another species was added can now
// be rejected by the validator, even with no teammate to share it.
export default async ({ played, readOff, searchReplay }) => {
  const format = 'gen9nationaldex', then = format + '@@@!nicknameclause';
  const play = name => played(then, [
    [{ name, species: 'Feraligatr', ability: 'Torrent', moves: ['Swords Dance'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  assert.equal(formatWhenPlayed(format, play('Megan').observed), format);
  const game = play('meganium-mega');
  assert.equal(formatWhenPlayed(format, game.observed), then);
  const sets = readOff(game);
  assert.equal(sets[0][0].name, 'meganium-mega');
  const trial = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 24 });
  assert(trial.built.report.complete, JSON.stringify(trial.built.report.diffs[0]));
};
