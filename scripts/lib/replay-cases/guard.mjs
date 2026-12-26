import assert from '../soft-assert.mjs';
import { formatWhenPlayed } from '../replay-source.mjs';
import { battleLines } from '../protocol.mjs';

export default async function ({ played, searchReplay }) {
  for (const move of ['Baneful Bunker', 'Burning Bulwark']) {
    const play = (formatid, item) => played(formatid, [
      [{ species: 'Dragonite', ability: 'Inner Focus', item, moves: ['Safeguard', 'Ice Spinner'] }],
      [{ species: 'Smeargle', ability: 'Own Tempo', moves: ['Agility', move, 'Thunder Wave'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2'], ['move 1', 'move 3']], 0);
    const format = 'gen9ou', today = play(format, 'Focus Sash');
    const said = '|-activate|p1a: Dragonite|move: Safeguard';
    const old = today.observed.slice();
    assert.equal(old.filter(line => line === said).length, 2);
    old.splice(old.indexOf(said), 1);
    const dated = (log, stamp) => formatWhenPlayed(format, log.map(line => line.startsWith('|t:|') ? `|t:|${stamp}` : line));
    const then = dated(old, 1711792800);
    assert(!dated(today.observed, 1798256081).includes('silentguardmod'));
    for (const item of ['Protective Pads', 'Focus Sash']) {
      const game = play(then, item);
      assert.deepEqual(battleLines(game.observed), battleLines(old));
      const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 2 });
      assert(built.report.complete);
    }
  }
}
