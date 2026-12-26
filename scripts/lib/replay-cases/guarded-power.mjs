import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { setsFromLog } from '../replay-source.mjs';

export default async ({ played }) => {
  const match = (move, hp, species = 'Great Tusk', ability = 'Protosynthesis') => played('gen9ou', [
    [{ species, ability, moves: [move], evs: { atk: 252 } }],
    [{ species: 'Great Tusk', ability: 'Protosynthesis', item: 'Leftovers', moves: ['Stealth Rock'], evs: { hp, def: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
  const read = async game => {
    const hidden = setsFromLog(game.observed, 'p2', game.formatid, { standIn: true, channel: 1 });
    const result = await inferSpreads({ ...game, sets: [game.sets[0], hidden.sets], known: [true, false], maxTrials: 120 });
    assert(result.complete);
    const p = result.pokemon.find(p => p.id === 'p2:0');
    const real = game.sets[1][0];
    assert(p.contains(real.evs, real.nature, real.ivs));
    return { p, used: result.events.some(e => e.damage) };
  };
  const game = match('Knock Off', 252);
  const { p, used } = await read(game);
  assert(used && p.spreads < p.from);
  const other = match('Knock Off', 240);
  const visible = g => g.observed.filter(l => !l.startsWith('|t:|'));
  assert.deepEqual(visible(other), visible(game));
  const alt = other.sets[1][0];
  assert(p.contains(alt.evs, alt.nature, alt.ivs));
  // A draw inside the same callback cannot be treated as a damage roll.
  const random = match('Fickle Beam', 252, 'Hydrapple', 'Regenerator');
  assert(random.observed.some(l => l.startsWith('|-damage|p2a:')));
  assert(!(await read(random)).used);
};
