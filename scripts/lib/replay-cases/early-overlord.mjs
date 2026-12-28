import assert from 'node:assert/strict';
import { inTodaysLines, oldDamageTurn } from '../older-logs.mjs';
import { battleLines } from '../protocol.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default ({ played, readOff }) => {
  for (const fainted of [true, false]) {
    const game = played('gen9ou', [
      [{ species: 'Ting-Lu', ability: 'Vessel of Ruin', moves: ['Earthquake'] }],
      [{ species: 'Clefable', ability: 'Unaware', level: 1, moves: ['Calm Mind'] },
        { species: 'Kingambit', ability: 'Supreme Overlord', moves: ['Protect'] }],
    ], ['team 1', 'team 12'], fainted ? [['move 1', 'move 1'], ['', 'switch 2']] : [['move 1', 'switch 2']], 0);
    const lines = game.observed.map(l => l.startsWith('|t:|') ? '|t:|1669493744' : l);
    const at = lines.findIndex(l => l.startsWith('|switch|p2a: Kingambit|'));
    assert(at > 0);
    const old = lines.toSpliced(at + 1, fainted ? 2 : 0, '|-ability|p2a: Kingambit|Supreme Overlord');
    const observed = inTodaysLines(old);
    assert.deepEqual(battleLines(observed), battleLines(lines));
    assert(verifiedReplay(observed, lines).match);
    assert.equal(oldDamageTurn(observed), fainted ? 1 : Infinity);
    assert.equal(oldDamageTurn(game.observed), Infinity);
    const king = readOff({ ...game, observed })[1][1];
    assert.equal(king.boxes.ability, 'read');
    assert.equal(king.ability, 'Supreme Overlord');
    assert.deepEqual(inTodaysLines(observed), observed);
  }
};
