import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { setsFromLog } from '../replay-source.mjs';

export default async ({ played }) => {
  const match = hp => played('gen9ou', [
    [{ species: 'Gholdengo', ability: 'Good as Gold', moves: ['Focus Blast'], evs: { spa: 252 } }],
    [{ species: 'Great Tusk', ability: 'Protosynthesis', moves: ['Bulk Up'], evs: { hp, spd: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
  const game = match(252);
  const hidden = setsFromLog(game.observed, 'p2', game.formatid, { standIn: true, channel: 1 });
  const result = await inferSpreads({ ...game, sets: [game.sets[0], hidden.sets], known: [true, false], maxTrials: 120 });
  assert(result.complete);
  assert(result.equipment.get('p2:0').items.length > 1);
  const p = result.pokemon.find(p => p.id === 'p2:0');
  const real = game.sets[1][0];
  assert(p.contains(real.evs, real.nature, real.ivs));
  assert(result.events.some(e => e.damage));
  assert(p.spreads < p.from);
  const alt = match(240);
  const visible = g => g.observed.filter(l => !l.startsWith('|t:|'));
  assert.deepEqual(visible(alt), visible(game));
  const other = alt.sets[1][0];
  assert(p.contains(other.evs, other.nature, other.ivs));
};
