import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { battleLines } from '../protocol.mjs';

export default async ({ played }) => {
  // The user's own HP after changing forme measures the hit more
  // precisely than the other side's two percentages do.
  const play = hp => played('gen9doublesou', [
    [{ species: 'Ogerpon-Wellspring', ability: 'Water Absorb', item: 'Wellspring Mask', teraType: 'Water',
      moves: ['Swords Dance', 'Horn Leech'], evs: { hp: 252 } },
      { species: 'Snorlax', ability: 'Thick Fat', moves: ['Amnesia'] },
      { species: 'Zoroark', ability: 'Illusion', moves: ['Nasty Plot'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Seismic Toss'] },
      { species: 'Corviknight', ability: 'Pressure', moves: ['Iron Defense'], evs: { hp, def: 252 } }],
  ], ['team 123', 'team 12'], [
    ['move 1 terastallize, move 1', 'move 1 1, move 1'],
    ['move 2 2, move 1', 'move 1 1, move 1'],
    ['move 2 2, switch 3', 'move 1 2, move 1'],
  ], 1);
  const game = play(236);
  const result = await inferSpreads({ ...game, known: [true, false] });
  assert(result.complete && !result.warnings.length);
  assert(result.events.some(e => e.turn === 2 && e.what.includes('drain')));
  const target = result.pokemon.find(p => p.id === 'p2:1');
  const log = ({ observed }) => battleLines(observed).join('\n');
  let matches = 0, kept = 0;
  for (let hp = 0; hp <= 252; hp += 4) {
    const other = play(hp), set = other.sets[1][1];
    const allowed = target.contains(set.evs, set.nature, set.ivs);
    if (allowed) kept++;
    if (log(other) === log(game)) {
      matches++;
      assert(allowed, String(hp));
    }
  }
  assert(matches > 1 && matches < 64);
  assert.equal(kept, matches);
};
