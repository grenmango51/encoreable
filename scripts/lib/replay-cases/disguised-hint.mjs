import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';
import { battleLines } from '../protocol.mjs';

export default async ({ played, searchReplay }) => {
  const hint = '|-hint|Since gen 7, Dark is immune to Prankster moves.';
  for (const disguise of [false, true]) {
    const teams = [
      [{ species: 'Sableye', ability: 'Prankster', moves: ['Will-O-Wisp'] }],
      disguise ? [{ species: 'Zoroark', ability: 'Illusion', moves: ['Nasty Plot'] },
        { species: 'Clefable', ability: 'Cute Charm', moves: ['Calm Mind'] }] :
        [{ species: 'Incineroar', ability: 'Blaze', moves: ['Swords Dance'] }],
    ];
    const play = format => played(format, teams, ['team 1', disguise ? 'team 12' : 'team 1'], [['move 1', 'move 1']], 0);
    const now = battleLines(play('gen9ou').observed);
    assert.equal(now.includes(hint), disguise);
    const immune = now.findIndex(l => l.startsWith('|-immune|'));
    assert(immune > 0);
    const old = disguise ? now.toSpliced(immune - 1, 1) : now.toSpliced(immune, 0, hint);
    const then = formatWhenPlayed('gen9ou', ['|t:|1704153600', ...old]);
    assert(then.includes('disguisedhintmod'));
    assert(!formatWhenPlayed('gen9ou', ['|t:|1704412800', ...old]).includes('disguisedhintmod'));
    const game = play(then);
    assert.deepEqual(battleLines(game.observed), old);
    const { built } = await searchReplay({ ...game, known: [true, true], maxTrials: 4 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
