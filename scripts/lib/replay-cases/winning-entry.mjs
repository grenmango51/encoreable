import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';
import { inTodaysLines } from '../older-logs.mjs';
import { battleLines } from '../protocol.mjs';

export default async ({ played, searchReplay }) => {
  const play = (format, terrain = 'Electric Terrain', nature = 'Jolly') => played(format, [
    [{ species: 'Mew', ability: 'Synchronize', moves: ['False Swipe', 'Spikes', terrain, 'Explosion'] },
      { species: 'Iron Leaves', ability: 'Quark Drive', nature, evs: { spe: 252 }, moves: ['Psyblade'] }],
    [{ species: 'Pichu', level: 1, ability: 'Lightning Rod', moves: ['Charm'] },
      { species: 'Magikarp', level: 1, ability: 'Swift Swim', moves: ['Splash'] }],
  ], ['team 12', 'team 12'], [
    ['move 1', 'move 1'], ['move 2', 'switch 2'], ['move 3', 'move 1'], ['move 4', 'move 1'], ['switch 2', 'switch 2'],
  ], 0);
  const now = play('gen9nationaldex').observed;
  const i = now.indexOf('|-damage|p2a: Pichu|0 fnt|[from] Spikes');
  const boost = ['|-activate|p1a: Iron Leaves|ability: Quark Drive', '|-start|p1a: Iron Leaves|quarkdrivespe'];
  assert(i > 0 && !now.includes(boost[0]) && now.includes('|win|A'));
  const early = now.toSpliced(i, 0, ...boost);
  const old = inTodaysLines(early.map(l => l.startsWith('|t:|') ? '|t:|1708267708' : l));
  const then = formatWhenPlayed('gen9nationaldex', old);
  assert(then.includes('lastentrymod'));
  assert(!formatWhenPlayed('gen9nationaldex', early).includes('lastentrymod'));
  const game = play(then);
  assert.deepEqual(battleLines(game.observed), battleLines(old));
  assert(!play(then, 'Misty Terrain').observed.includes(boost[0]));
  assert(play(then, 'Electric Terrain', 'Brave').observed.includes('|-start|p1a: Iron Leaves|quarkdriveatk'));
  const { built } = await searchReplay({ ...game, observed: old, known: [true, true], maxTrials: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
