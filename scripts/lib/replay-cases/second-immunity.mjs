import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';
import { battleLines } from '../protocol.mjs';

export default async ({ played, searchReplay }) => {
  const format = 'gen9doublesou';
  const play = (id, second = 'Sylveon') => played(id, [
    [{ species: 'Dragapult', ability: 'Clear Body', moves: ['Dragon Darts'] },
      { species: 'Dondozo', ability: 'Unaware', moves: ['Protect'] }],
    [{ species: 'Clefable', ability: 'Unaware', moves: ['Life Dew'] },
      { species: second, ability: 'Cute Charm', moves: ['Rain Dance'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1']], 0);
  const now = battleLines(play(format).observed);
  assert(!now.some(line => line.startsWith('|-immune|')));
  const then = [...now];
  then.splice(1 + then.findIndex(l => l.includes('|Dragon Darts|')), 0, '|-immune|p2b: Sylveon');
  const older = formatWhenPlayed(format, ['|t:|1708067661', ...then]);
  assert(!formatWhenPlayed(format, ['|t:|1798256081', ...then]).includes('secondimmunitymod'));
  assert(!formatWhenPlayed(format, ['|t:|1708067661', ...now]).includes('secondimmunitymod'));
  const game = play(older);
  assert.deepEqual(battleLines(game.observed), then);
  assert.deepEqual(battleLines(play(older, 'Milotic').observed), battleLines(play(format, 'Milotic').observed));
  const result = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
