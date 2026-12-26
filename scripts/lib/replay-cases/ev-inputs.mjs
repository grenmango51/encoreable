import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';

// The same stored stat can come from different inputs. Both original
// pairs still have to fit under the budget, including the last few EVs.
export default async ({ played }) => {
  const game = played('gen9ou', [
    [{ species: 'Garchomp', ability: 'Rough Skin', moves: ['Earthquake'], evs: { atk: 252 } }],
    [{ species: 'Umbreon', ability: 'Synchronize', moves: ['Moonlight'], nature: 'Bold',
      evs: { hp: 248, def: 252, spd: 6 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
  const result = await inferSpreads({ ...game, known: [true, false] });
  assert(result.complete);
  assert.deepEqual(result.warnings, []);
  const mon = result.pokemon.find(p => p.id === 'p2:0');
  assert(mon.contains({ hp: 248, def: 252, spd: 6 }, 'Bold', { hp: 31 }));
  assert(mon.contains({ hp: 252, def: 252, spd: 6 }, 'Bold', { hp: 30 }));
  assert(!mon.contains({ hp: 252, def: 252, spd: 7 }, 'Bold', { hp: 30 }));
  const counts = result.census.counts;
  assert(counts['EV stat inputs'] > 0);
  assert(counts['EV stat inputs'] * 80 < counts['EV stat pairs']);
};
