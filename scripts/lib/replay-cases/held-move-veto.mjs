import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { containsSpread } from '../inference/knowledge.mjs';

export default async ({ played, readOff }) => {
  // A full National Dex item pool exceeds the assignment cap. Once
  // the holder's item is specified, the other slots fit.
  const game = played('gen9championsnationaldex', [
    [{ species: 'Toxapex', ability: 'Regenerator', moves: ['Haze'], evs: { hp: 32, def: 32, spd: 2 } }],
    [{ species: 'Kingambit', ability: 'Defiant', moves: ['Iron Head', 'Swords Dance'],
      nature: 'Adamant', evs: { atk: 32, hp: 32, spe: 2 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2']], 1);
  const sets = [game.sets[0], readOff(game)[1]];
  const r = await inferSpreads({ ...game, sets, known: [true, false], battleDate: '2026-12-20' });
  assert(r.complete);
  assert.deepEqual(r.warnings, []);
  const [real] = game.sets[1];
  const { items, classes } = r.equipment.get('p2:0');
  assert(items.includes(''));
  for (const item of ['Choice Band', 'Choice Scarf', 'Choice Specs', 'Assault Vest']) {
    assert(!items.includes(item));
    assert(!classes.some(c => c.items.includes(item)));
  }
  assert(classes.some(c => c.items.includes('') && c.abilities.includes(real.ability) &&
    containsSpread(c.knowledge, real.evs, real.nature)));
};
