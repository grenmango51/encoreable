import assert from '../soft-assert.mjs';
import { inferSpreads } from '../inference/infer.mjs';
import { battleLines } from '../protocol.mjs';

// The same item heals twice, on either side of the weather-dependent
// recovery. A single maximum must be able to reproduce all three.
export default async function ({ played, readOff }) {
  const play = hp => played('gen9ou', [
    [{ species: 'Umbreon', ability: 'Synchronize', moves: ['Calm Mind', 'Moonlight'], item: 'Leftovers', evs: { hp, def: 1 } }],
    [{ species: 'Pachirisu', ability: 'Volt Absorb', moves: ['Rain Dance', 'Super Fang'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2'], ['move 2', 'move 1']], 2);
  const game = play(252);
  const result = await inferSpreads({ ...game, sets: [readOff(game)[0], game.sets[1]], known: [false, true], maxTrials: 48 });
  assert(result.complete);
  assert.deepEqual(result.events.filter(e => e.residual === '-heal').map(e => e.what),
    ["Umbreon's Leftovers", 'Moonlight healed Umbreon', "Umbreon's Leftovers"]);
  const user = result.pokemon.find(p => p.id === 'p1:0');
  let witnesses = 0;
  for (let hp = 0; hp <= 252; hp += 4) {
    const other = play(hp);
    if (battleLines(other.observed).join('\n') !== battleLines(game.observed).join('\n')) continue;
    const set = other.sets[0][0];
    assert(user.contains(set.evs, set.nature, set.ivs));
    witnesses++;
  }
  assert(witnesses > 1);
}
