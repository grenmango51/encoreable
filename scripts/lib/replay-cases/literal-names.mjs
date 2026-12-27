import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';
import { unmaskIllusion } from '../protocol.mjs';

export default async ({ played }) => {
  // A rename on takeover and a disguise breaking both put the original
  // name into an earlier or later line. Neither name is a replacement pattern.
  for (const name of ['A$$B', 'A$&B', 'A$1B']) {
    const { observed } = played('gen9ou', [
      [{ species: 'Zoroark', name, ability: 'Illusion', moves: ['Calm Mind'] },
        { species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
      [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Stealth Rock', 'Seismic Toss'] }],
    ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2']], 0);
    const lines = observed.map(l => l.replace('|player|p1|A|', () => `|player|p1|${name}|`));
    lines.splice(lines.indexOf('|turn|1'), 0, '|player|p1|A|');
    const side = `|-sidestart|p1: ${name}|move: Stealth Rock`;
    assert(inTodaysLines(lines).includes(side));
    assert(observed.some(l => l.startsWith(`|replace|p1a: ${name}|`)));
    assert(unmaskIllusion(observed).lines.includes(`|move|p1a: ${name}|Calm Mind|p1a: ${name}`));
  }
};
