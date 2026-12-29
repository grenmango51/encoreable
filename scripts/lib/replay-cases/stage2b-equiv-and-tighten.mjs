import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { itemEquivMap } from '../inference/equipment.mjs';
import { inferSpreads } from '../inference/infer.mjs';
import { setsFromLog } from '../replay-source.mjs';
import {
  KEYS, SPAN, containsSpread, freshKnowledge, keyOf, spreadsLeft, tighten,
} from '../inference/knowledge.mjs';

const { Dex } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played, bench }) => {
  const dex = Dex.forFormat('gen9championsnationaldex');

  // 1. `itemEquivMap` derives mechanically identical item groups from Showdown's dex.
  const eq = itemEquivMap(dex);
  const powers = ['poweranklet', 'powerband', 'powerbelt', 'powerbracer', 'powerlens', 'powerweight'];
  assert(eq.get(powers[0]) !== undefined, 'Power items must form an equivalence group');
  for (const id of powers) assert.equal(eq.get(id), eq.get(powers[0]), `${id} must share Power item group`);
  assert.equal(eq.get('laggingtail'), eq.get('fullincense'), 'Lagging Tail and Full Incense must share a group');
  assert(eq.get('laggingtail') !== undefined && eq.get('laggingtail') !== eq.get(powers[0]));
  assert.equal(eq.get('kingsrock'), eq.get('razorfang'), "King's Rock and Razor Fang must share a group");
  // Distinct mechanics (different Fling power, grounded/consume/stateful effects) must stay separate.
  for (const distinct of ['ironball', 'machobrace', 'choicescarf', 'leftovers', 'airballoon', 'sitrusberry']) {
    assert.equal(eq.get(distinct), undefined, `${distinct} must not collapse into another item group`);
  }

  // 2. Fast `!spent` `tighten` must match exact budget arithmetic on budgeted,
  // narrowed, multi-nature, and manually unbudgeted key masks.
  const kn = freshKnowledge(null, false, false, dex);
  assert.equal(tighten(kn), false, 'fresh multi-nature Champions knowledge is already tight');
  assert.equal(kn.budgeted, true);

  // Restrict atk >= 20, spa >= 18, spe >= 10 -> minFlat = 48 -> maxKey = 18.
  const kn1 = freshKnowledge(null, false, false);
  kn1.dom.atk.fill(0, 0, 20);
  kn1.dom.spa.fill(0, 0, 18);
  kn1.dom.spe.fill(0, 0, 10);
  // Restrict keys so minKeySum = 12 (only hp=12, def=0, spd=0 and hp=20, def=0, spd=0).
  kn1.keys.fill(0);
  const kKeep = keyOf(12, 0, 0);
  const kCut = keyOf(20, 0, 0);
  kn1.keys[kKeep] = 1;
  kn1.keys[kCut] = 1;
  assert.equal(tighten(kn1), true, 'tighten must cut over-budget keys and flat values');
  assert.equal(kn1.keys[kKeep], 1, 'key sum 12 + minFlat 48 = 60 <= 66 must survive');
  assert.equal(kn1.keys[kCut], 0, 'key sum 20 + minFlat 48 = 68 > 66 must be cut');
  // With minKeySum = 12: atk max = 66 - (12+18+10) = 26, spa max = 24, spe max = 16.
  assert.equal(kn1.dom.atk[26], 1);
  assert.equal(kn1.dom.atk[27], 0);
  assert.equal(kn1.dom.spa[24], 1);
  assert.equal(kn1.dom.spa[25], 0);
  assert.equal(kn1.dom.spe[16], 1);
  assert.equal(kn1.dom.spe[17], 0);
  assert.equal(tighten(kn1), false, 'second tighten must be a no-op');

  // Unbudgeted synthetic mask (manually set key with sum 96 > BUDGET): tighten must still cut it.
  const knSyn = {
    known: false, spent: false,
    keys: new Uint8Array(KEYS),
    dom: { atk: new Uint8Array(SPAN).fill(1), spa: new Uint8Array(SPAN).fill(1), spe: new Uint8Array(SPAN).fill(1) },
    ties: {},
  };
  knSyn.keys[keyOf(0, 0, 0)] = 1;
  knSyn.keys[keyOf(32, 32, 32)] = 1;
  assert.equal(tighten(knSyn), true, 'unbudgeted over-66 key must still be cut');
  assert.equal(knSyn.keys[keyOf(0, 0, 0)], 1);
  assert.equal(knSyn.keys[keyOf(32, 32, 32)], 0);
  assert.equal(knSyn.budgeted, true);

  // 3. Closed-sheet Champions NatDex battle: mechanically identical items collapse
  // into single Stage 2B classes, real set survives under VERIFY_ROWS + VERIFY_HIDDEN,
  // and unchanged Stage 2B equipment triggers zero false rereads.
  const game = played('gen9championsnationaldex', [
    [
      { species: 'Skarmory', ability: 'Sturdy', nature: 'Impish', item: 'Leftovers', evs: { hp: 32, def: 32, spe: 2 }, moves: ['Spikes', 'Protect'] },
      ...bench.slice(0, 5),
    ],
    [
      { species: 'Garchomp', ability: 'Rough Skin', nature: 'Jolly', item: 'Power Anklet', evs: { hp: 2, atk: 32, spe: 32 }, moves: ['Earthquake', 'Protect'] },
      ...bench.slice(0, 5),
    ],
  ], ['team 123456', 'team 123456'], [
    ['move 2', 'move 2'],
    ['move 1', 'move 2'],
  ], 1);

  const prevRows = process.env.ENCOREABLE_VERIFY_ROWS;
  const prevHidden = process.env.ENCOREABLE_VERIFY_HIDDEN;
  process.env.ENCOREABLE_VERIFY_ROWS = '1';
  process.env.ENCOREABLE_VERIFY_HIDDEN = '1';
  const p2Read = setsFromLog(game.observed, 'p2', game.formatid, { standIn: true, channel: 1 }).sets;
  try {
    const res = await inferSpreads({
      ...game,
      sets: [game.sets[0], p2Read],
      known: [true, false],
      battleDate: '2026-12-20',
    });
    assert(res.complete, `expected complete rebuild, got ${res.stop}`);
    const p2 = res.pokemon.find(p => p.id === 'p2:0');
    assert(p2 && containsSpread(res.knowledge.get('p2:0'), game.sets[1][0].evs, 'Jolly'),
      'real Garchomp spread must survive closed-sheet inference');
    const eqP2 = res.equipment?.get('p2:0');
    assert(eqP2, 'closed-sheet equipment map must include p2:0');
    assert(eqP2.items.includes('Power Anklet'), 'real item Power Anklet must survive');
    const powerClasses = eqP2.classes.filter(c => c.items.includes('Power Anklet'));
    assert(powerClasses.length >= 1, 'Power Anklet must belong to at least one class');
    assert(powerClasses.every(cls => powers.every(id => cls.items.some(x => x.toLowerCase().replace(/[^a-z0-9]/g, '') === id))),
      'all six Power items must share every Stage 2B equipment class containing Power Anklet');
    assert(powerClasses.some(cls => containsSpread(cls.knowledge, game.sets[1][0].evs, 'Jolly')),
      'a Power-item class must keep the real spread');
    assert.equal(res.census?.counts?.['closed classes read again on narrower hidden lists'] || 0, 0,
      'unchanged Stage 2B equipment lists must not trigger false rereads');
    assert(spreadsLeft(res.knowledge.get('p2:0')) > 0);
  } finally {
    if (prevRows === undefined) delete process.env.ENCOREABLE_VERIFY_ROWS;
    else process.env.ENCOREABLE_VERIFY_ROWS = prevRows;
    if (prevHidden === undefined) delete process.env.ENCOREABLE_VERIFY_HIDDEN;
    else process.env.ENCOREABLE_VERIFY_HIDDEN = prevHidden;
  }
};
