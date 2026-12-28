import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  for (const pivot of [true, false]) {
    const { observed } = played('gen9nationaldex', [
      [{ species: 'Zoroark-Hisui', ability: 'Illusion', nature: 'Timid', evs: { spe: 252 }, moves: ['U-turn'] },
        { species: 'Garchomp', ability: 'Rough Skin', moves: ['Protect'] },
        { species: 'Mienshao', ability: 'Regenerator', moves: ['U-turn'] }],
      [{ species: 'Tyranitar', ability: 'Unnerve', moves: ['Pursuit'] }],
    ], ['team 123', 'team 1'], [[pivot ? 'move 1' : 'switch 2', 'move 1']], 0);
    const reveal = observed.filter(line => /^\|(?:replace|-end)\|/.test(line));
    assert.equal(reveal.length, pivot ? 2 : 0);
    const then = observed.map(line => line.startsWith('|t:|') ? '|t:|1750000000' : line);
    // Both used to show the disguise ending. Only the voluntary switch changed.
    const old = pivot ? then : then.flatMap(line => line === '|faint|p1a: Mienshao' ?
      ['|replace|p1a: Zoroark|Zoroark-Hisui, M', '|-end|p1a: Zoroark|Illusion', '|faint|p1a: Zoroark'] : [line]);
    assert.deepEqual(inTodaysLines(old), then);
  }
};
