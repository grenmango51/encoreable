import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default ({ played }) => {
  for (const foe of [{ species: 'Regigigas', nature: 'Brave', ability: 'Slow Start', moves: ['Protect'] },
    { species: 'Kingambit', ability: 'Supreme Overlord', moves: ['Swords Dance'] }]) {
    const { observed } = played('gen9nationaldex', [
      [{ species: 'Sandy Shocks', ability: 'Protosynthesis', nature: 'Timid', evs: { spe: 252 }, moves: ['Charge'] }, foe],
      [{ species: 'Porygon2', ability: 'Trace', evs: { spe: 252 }, moves: ['Recover'] },
        { species: 'Mew', item: 'Normal Gem', nature: 'Adamant', evs: { atk: 252 }, ability: 'Synchronize', moves: ['Explosion', 'Stealth Rock'] }],
    ], ['team 12', 'team 12'], [['move 1', 'switch 2'], ['move 1', 'move 2'], ['move 1', 'move 1'], ['switch 2', 'switch 2']], 0);
    const at = observed.findIndex(l => l.includes('|[from] ability: Trace|'));
    assert(observed[at - 1].startsWith('|switch|p2a: Porygon2|'));
    const pair = observed[at + 1].startsWith('|-activate|');
    const stamp = pair ? 1743634000 : 1758067904;
    const lines = observed.map(l => l.startsWith('|t:|') ? '|t:|' + stamp : l);
    // One copy started twice in succession. The other started again
    // after the original holder's own entry announcements.
    const extra = pair ? lines.slice(at + 1, at + 3) : [lines[at + 1]];
    const old = lines.toSpliced(pair ? at + 6 : at + 2, 0, ...extra);
    if (pair) old.splice(at, 3, ...extra, lines[at].replace('|Trace|[from]', '|[from]'));
    assert.deepEqual(inTodaysLines(old), lines);
    assert.deepEqual(inTodaysLines(observed), observed);
    const wrong = old.with(pair ? at + 7 : at + 2, '|-start|p2a: Porygon2|something else');
    assert(inTodaysLines(wrong).includes('|-start|p2a: Porygon2|something else'));
  }

  // A transformed ability has already started when its hint appears.
  const { observed } = played('gen9nationaldex', [
    [{ species: 'Stunfisk-Galar', ability: 'Mimicry', moves: ['Stealth Rock'] }],
    [{ species: 'Espeon', ability: 'Magic Bounce', moves: ['Calm Mind'] },
      { species: 'Ditto', ability: 'Imposter', moves: ['Transform'] }],
  ], ['team 1', 'team 12'], [['move 1', 'switch 2']], 0);
  const lines = observed.map(l => l.startsWith('|t:|') ? '|t:|1729738989' : l);
  const at = lines.findIndex(l => l.startsWith('|-transform|'));
  assert(at > 0 && lines[at + 1].endsWith('|[from] ability: Mimicry') && lines[at + 2].startsWith('|-hint|'));
  assert.deepEqual(inTodaysLines(lines), lines);
  assert.deepEqual(inTodaysLines(observed), observed);
};
