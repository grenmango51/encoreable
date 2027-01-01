import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';
import { battleLines } from '../protocol.mjs';

export default async ({ played, searchReplay }) => {
  for (const [species, ability] of [['Tapu Koko', 'Electric Surge'], ['Tapu Fini', 'Misty Surge']]) {
    const play = (format, first = 'move 1', contact = false) => played(format, [
      [{ species: 'Breloom', ability: 'Effect Spore', moves: ['Spore', 'Swords Dance'] }],
      [{ species: 'Snorlax', ability: 'Immunity', moves: ['Curse'] },
        { species, ability, moves: [contact ? 'Knock Off' : 'Calm Mind'] }],
    ], ['team 1', 'team 12'], [[first, 'move 1'], [contact ? 'move 2' : 'move 1', 'switch 2'],
      ...contact ? [['move 2', 'move 1']] : []], 0, '1,2,3,8');
    const now = battleLines(play('gen9nationaldex').observed);
    const at = now.findIndex(l => l.startsWith('|-activate|p2a: ' + species + '|move: '));
    assert(at > 0, now.join('\n'));
    const old = now.toSpliced(at, 1, '|-message|Sleep Clause Mod activated.',
      "|-hint|Sleep Clause Mod prevents players from putting more than one of their opponent's Pokemon to sleep at a time");
    const then = formatWhenPlayed('gen9nationaldex', ['|t:|1720000000', ...old]);
    assert(then.includes('clausefirstmod'));
    assert(!formatWhenPlayed('gen9nationaldex', ['|t:|1750000000', ...old]).includes('clausefirstmod'));
    assert(!formatWhenPlayed('gen9nationaldex', ['|t:|1720000000', ...now]).includes('clausefirstmod'));
    const game = play(then);
    assert.deepEqual(battleLines(game.observed), old);
    assert.deepEqual(battleLines(play(then, 'move 2').observed), battleLines(play('gen9nationaldex', 'move 2').observed));
    // The terrain can also refuse silently on contact.
    if (species === 'Tapu Fini') {
      const after = battleLines(play(then, 'move 1', true).observed);
      const bare = battleLines(play('gen9nationaldex', 'move 1', true).observed);
      const hit = bare.findIndex(l => l.startsWith('|-damage|p1a: Breloom|'));
      assert(hit > 0);
      assert.deepEqual(after, bare.toSpliced(hit + 1, 0, ...old.slice(at, at + 2)));
    }
    const { built } = await searchReplay({ ...game, known: [true, true], maxTrials: 1 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
