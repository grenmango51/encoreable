import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';
import { battleLines } from '../protocol.mjs';

export default async ({ played, searchReplay }) => {
  const format = 'gen9doublesou';
  const play = (id, target, first = 'Umbreon') => played(id, [
    [{ species: 'Snorlax', ability: 'Thick Fat', moves: ['Block'] },
      { species: 'Chansey', ability: 'Natural Cure', moves: ['Soft-Boiled'] }],
    [{ species: first, ability: first === 'Umbreon' ? 'Synchronize' : 'Levitate', moves: ['Calm Mind'] },
      { species: 'Dragapult', ability: 'Clear Body', moves: ['Agility'] }],
  ], ['team 12', 'team 12'], [[`move 1 ${target}, move 1`, 'move 1, move 1']], 0);
  const now = battleLines(play(format, 2).observed);
  const at = now.indexOf('|-immune|p2b: Dragapult');
  assert(at > 0);
  const old = now.toSpliced(at - 1, 2, '|move|p1a: Snorlax|Block||[still]', '|-fail|p1a: Snorlax');
  const then = formatWhenPlayed(format, ['|t:|1787202200', ...old]);
  assert.equal(formatWhenPlayed(format, ['|t:|1798256081', ...old]), format);
  assert.equal(formatWhenPlayed(format, ['|t:|1787202200', ...now]), format);
  const game = play(then, 2);
  assert.deepEqual(battleLines(game.observed), old);
  assert.deepEqual(battleLines(play(then, 1).observed), battleLines(play(format, 1).observed));
  // Either target could give the same failure.
  assert.deepEqual(battleLines(play(then, 1, 'Mismagius').observed), battleLines(play(then, 2, 'Mismagius').observed));
  const result = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));

  // The secondary use names its source even when it omits the target.
  const reflect = id => played(id, [
    [{ species: 'Gengar', ability: 'Cursed Body', moves: ['Mean Look'] },
      { species: 'Slowpoke', ability: 'Own Tempo', moves: ['Amnesia'] }],
    [{ species: 'Hatterene', ability: 'Magic Bounce', moves: ['Calm Mind'] },
      { species: 'Cloyster', ability: 'Skill Link', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1']], 0);
  const current = battleLines(reflect(format).observed);
  const hit = current.indexOf('|-immune|p1a: Gengar');
  assert(hit > 0);
  const bounced = current.toSpliced(hit - 1, 2,
    '|move|p2a: Hatterene|Mean Look||[from] ability: Magic Bounce|[still]', '|-fail|p2a: Hatterene');
  const earlier = reflect(formatWhenPlayed(format, ['|t:|1787202200', ...bounced]));
  assert.deepEqual(battleLines(earlier.observed), bounced);
  assert.equal(formatWhenPlayed(format, ['|t:|1798256081', ...bounced]), format);
  const restored = await searchReplay({ ...earlier, known: [true, true], maxTrials: 1 });
  assert(restored.built.report.complete, JSON.stringify(restored.built.report.diffs[0]));
};
