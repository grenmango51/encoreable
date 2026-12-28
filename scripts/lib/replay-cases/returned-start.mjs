import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default function ({ played }) {
  // When the gas lifted a faster ability announced itself first.
  for (const [species, ability] of [['Ninetales-Alola', 'Snow Warning'], ['Weavile', 'Pressure']]) {
    const game = played('gen9doublesou', [
      [{ species: 'Weezing', level: 5, ability: 'Neutralizing Gas', moves: ['Taunt'], evs: { spe: 252 } },
       { species: 'Regigigas', level: 5, ability: 'Slow Start', moves: ['Knock Off'], ivs: { spe: 0 } },
       { species: 'Slowbro', ability: 'Regenerator', moves: ['Protect'] }],
      [{ species, ability, moves: ['Protect'] },
       { species: 'Gardevoir', ability: 'Synchronize', moves: ['Dazzling Gleam'] }],
    ], ['team 123', 'team 12'], [['move 1 1, move 1 1', 'move 1, move 1']], 0);
    const started = '|-start|p1b: Regigigas|ability: Slow Start';
    const today = game.observed.map(l => l.startsWith('|t:|') ? '|t:|1754553600' : l);
    assert(today[today.indexOf(started) - 1].includes(ability));
    assert.deepEqual(inTodaysLines(today), today);
    assert.deepEqual(inTodaysLines(today.filter(l => l !== started)), today);
  }
};
