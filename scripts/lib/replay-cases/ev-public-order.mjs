import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, readOff }) => {
  const match = (changes, item = 'Air Balloon') => played('gen9ou', [
    [{ species: 'Jolteon', ability: 'Volt Absorb', moves: ['Calm Mind'], ...changes }],
    [{ species: 'Articuno', ability: 'Pressure', item: 'Air Balloon', moves: ['Haze'], nature: 'Quiet', ivs: { spe: 0 }, evs: { hp: 4 } },
      { species: 'Pelipper', ability: 'Keen Eye', item, moves: ['Roost'], nature: 'Timid', evs: { spe: 252 } }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 1', 'switch 2'], ['move 1', 'move 1']], 0);
  const game = match({ nature: 'Quiet', ivs: { spe: 0 }, evs: { hp: 4 } });
  const other = match({ item: 'Iron Ball', nature: 'Timid', evs: { spe: 252 } });
  assert(verifiedReplay(game.observed, other.observed).match);
  // With the two opponents' items announced, a slow Jolteon and a
  // fast one holding Iron Ball both fit. An intermediate Speed can
  // meet either order in isolation, requiring two different items.
  const sets = readOff(game);
  const r = await inferSpreads({ ...game, sets, known: [false, false] });
  assert(r.complete, JSON.stringify(r.built.report.diffs));
  assert.deepEqual(r.warnings, []);
  const kn = r.knowledge.get('p1:0');
  for (const { sets } of [game, other]) {
    const [set] = sets[0];
    assert(acceptsEVs(kn, set.evs, set.nature, set.ivs || {}));
  }
  const items = r.equipment.get('p1:0').items;
  assert(items.includes('') && items.includes('Iron Ball') && !items.includes('Choice Scarf'));
  const middle = { nature: 'Serious', evs: { spe: 48 } };
  assert(!acceptsEVs(kn, middle.evs, middle.nature, {}));

  // If the second item is hidden, the opposing Speed must allow
  // for every item. The same intermediate spread now has a witness.
  const open = match(middle, 'Choice Scarf');
  assert(verifiedReplay(open.observed, match(other.sets[0][0], '').observed).match);
  const loose = await inferSpreads({ ...open, sets: readOff(open), known: [false, false] });
  assert(loose.complete);
  assert(acceptsEVs(loose.knowledge.get('p1:0'), middle.evs, middle.nature, {}));
};
