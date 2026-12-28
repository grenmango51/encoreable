import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { setsFromLog } from '../replay-source.mjs';
import { clearCensus, takeCensus } from '../inference/census.mjs';

export default async ({ played, bench }) => {
  // 1. Holder-scoped isOurs: p1 holds Leftovers (heals on turn 1) and Choice
  // Band (locks on turn 1), while p2 switches in a second Pokemon on turn 2
  // that takes damage without healing and uses two different moves. Another
  // holder's Leftovers/Choice Band must not anchor actedAt to turn 1 or taint
  // ourDepth, so both items are refuted on p2:1.
  const game1 = played('gen9ou', [
    [
      { species: 'Dondozo', ability: 'Unaware', item: 'Leftovers', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Tackle', 'Protect'] },
      { species: 'Great Tusk', ability: 'Protosynthesis', item: 'Choice Band', nature: 'Adamant', evs: { atk: 252, spe: 252 }, moves: ['Earthquake'] },
    ],
    [
      { species: 'Corviknight', ability: 'Pressure', item: 'Air Balloon', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Drill Peck', 'Roost'] },
      { species: 'Alomomola', ability: 'Healer', item: '', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Rain Dance', 'Protect'] },
    ],
  ], ['team 12', 'team 12'], [
    ['move 1', 'move 1'],
    ['move 1', 'switch 2'],
    ['move 2', 'move 1'],
    ['move 1', 'move 2'],
  ], 1);
  const p2Read1 = setsFromLog(game1.observed, 'p2', game1.formatid, { standIn: true, channel: 1 }).sets;
  const r1 = await inferSpreads({ ...game1, sets: [game1.sets[0], p2Read1], known: [true, false], battleDate: '2026-12-20' });
  assert(r1.complete, `expected complete rebuild for game1, got ${r1.stop}`);
  const eq1 = r1.equipment.get('p2:1');
  assert(!eq1.items.includes('Leftovers'), 'Leftovers must be refuted on p2:1 even when p1:0 heals with Leftovers on turn 1');
  assert(!eq1.items.includes('Choice Band'), 'Choice Band must be refuted on p2:1 after using two distinct moves');
  const mon1 = r1.pokemon.find(p => p.id === 'p2:1');
  assert(mon1.contains(game1.sets[1][1].evs, game1.sets[1][1].nature, game1.sets[1][1].ivs), 'real p2:1 spread must survive');

  // 2. Transfer soundness (Trick): p1:0 uses Trick on turn 1 and receives
  // p2:0's Leftovers, healing on turn 1 while p2:0 does not heal. Leftovers
  // must stay possible on p2:0 because effectTransferred fires on item swap.
  const game2 = played('gen9ou', [
    [{ species: 'Gholdengo', ability: 'Good as Gold', item: '', nature: 'Timid', evs: { spa: 252, spe: 252 }, moves: ['Trick', 'Shadow Ball'] }],
    [{ species: 'Dondozo', ability: 'Unaware', item: 'Leftovers', nature: 'Impish', evs: { hp: 252, spd: 252 }, moves: ['Tackle', 'Rain Dance'] }],
  ], ['team 1', 'team 1'], [
    ['move 1', 'move 1'],
    ['move 2', 'move 2'],
  ], 1);
  const p2Read2 = setsFromLog(game2.observed, 'p2', game2.formatid, { standIn: true, channel: 1 }).sets;
  const r2 = await inferSpreads({ ...game2, sets: [game2.sets[0], p2Read2], known: [true, false], battleDate: '2026-12-20' });
  assert(r2.complete, `expected complete rebuild for game2, got ${r2.stop}`);
  assert(r2.equipment.get('p2:0').items.includes('Leftovers'), 'Trick-transferred Leftovers must remain possible on p2:0');
  const mon2 = r2.pokemon.find(p => p.id === 'p2:0');
  assert(mon2.contains(game2.sets[1][0].evs, game2.sets[1][0].nature, game2.sets[1][0].ivs), 'real Trick p2:0 spread must survive');

  // 3. Ability transfer soundness (Skill Swap): p1:0 swaps abilities with p2:0.
  const game3 = played('gen9ou', [
    [{ species: 'Gardevoir', ability: 'Synchronize', item: '', nature: 'Timid', evs: { spa: 252, spe: 252 }, moves: ['Skill Swap', 'Calm Mind'] }],
    [{ species: 'Dondozo', ability: 'Unaware', item: '', nature: 'Impish', evs: { hp: 252, spd: 252 }, moves: ['Rain Dance', 'Protect'] }],
  ], ['team 1', 'team 1'], [
    ['move 1', 'move 1'],
    ['move 2', 'move 2'],
  ], 1);
  const p2Read3 = setsFromLog(game3.observed, 'p2', game3.formatid, { standIn: true, channel: 1 }).sets;
  const r3 = await inferSpreads({ ...game3, sets: [game3.sets[0], p2Read3], known: [true, false], battleDate: '2026-12-20' });
  assert(r3.complete, `expected complete rebuild for game3, got ${r3.stop}`);
  assert(r3.equipment.get('p2:0').abilities.includes('Unaware'), 'Skill Swap ability Unaware must remain possible on p2:0');

  // 4. Gen 3 dead quickClawRoll + holder-scoped Leftovers across 5 turns:
  // p1:0 holds Leftovers and heals every turn; p2:0 takes damage on turn 4
  // without healing. Without deadQuickClaw, 4 turns of randomChance(1, 5)
  // branch exponentially; with it + holder scoping, Leftovers is refuted.
  const game4 = played('gen3ou', [
    [{ species: 'Zapdos', ability: 'Pressure', item: 'Leftovers', nature: 'Timid', evs: { hp: 252, spe: 252 }, moves: ['Rain Dance', 'Thunderbolt'] }],
    [{ species: 'Blissey', gender: 'F', ability: 'Natural Cure', item: '', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Pound', 'Soft-Boiled'] }],
  ], ['move 1', 'move 1'], [
    ['move 1', 'move 1'],
    ['move 1', 'move 1'],
    ['move 2', 'move 1'],
    ['move 1', 'move 1'],
  ], 1);
  const p2Read4 = setsFromLog(game4.observed, 'p2', game4.formatid, { standIn: true, channel: 1 }).sets;
  const r4 = await inferSpreads({ ...game4, sets: [game4.sets[0], p2Read4], known: [true, false], battleDate: '2026-12-20' });
  assert(r4.complete, `expected complete rebuild for game4, got ${r4.stop}`);
  assert(!r4.equipment.get('p2:0').items.includes('Leftovers'), 'Gen 3 Leftovers on p2:0 must be refuted even with p1 Leftovers and 4 turns of quickClawRoll');
  const mon4 = r4.pokemon.find(p => p.id === 'p2:0');
  assert(mon4.contains(game4.sets[1][0].evs, game4.sets[1][0].nature, game4.sets[1][0].ivs), 'real Gen 3 Blissey spread must survive');

  // 5. Gen 3 real Quick Claw soundness (historical Quick Claw lifted): when
  // p2:0 actually holds Quick Claw, Quick Claw and the real spread must survive.
  const game5 = played('gen3ou@@@+item:quickclaw', [
    [{ species: 'Swampert', gender: 'M', ability: 'Torrent', item: 'Leftovers', nature: 'Relaxed', evs: { hp: 252, def: 252 }, moves: ['Surf'] }],
    [{ species: 'Snorlax', gender: 'M', ability: 'Thick Fat', item: 'Quick Claw', nature: 'Careful', evs: { hp: 252, spd: 252 }, moves: ['Amnesia'] }],
  ], ['move 1', 'move 1'], [
    ['move 1', 'move 1'],
  ], 1);
  const p2Read5 = setsFromLog(game5.observed, 'p2', game5.formatid, { standIn: true, channel: 1 }).sets;
  const r5 = await inferSpreads({ ...game5, sets: [game5.sets[0], p2Read5], known: [true, false], battleDate: '2026-12-20' });
  assert(r5.complete, `expected complete rebuild for game5, got ${r5.stop}`);
  assert(r5.equipment.get('p2:0').items.includes('Quick Claw'), 'real Quick Claw on Gen 3 Snorlax must survive');
  const mon5 = r5.pokemon.find(p => p.id === 'p2:0');
  assert(mon5.contains(game5.sets[1][0].evs, game5.sets[1][0].nature, game5.sets[1][0].ivs), 'real Gen 3 Quick Claw Snorlax spread must survive');

  // 6. Static guard inertness + active pure-modifier skip + Choice Scarf/Band
  // refutation over damage rolls when prefixMatches is true.
  clearCensus();
  const game6 = played('gen9ou', [
    [{ species: 'Dondozo', ability: 'Unaware', item: '', nature: 'Careful', evs: { hp: 252, spd: 252 }, moves: ['Tackle', 'Protect'] }],
    [{ species: 'Kommo-o', ability: 'Bulletproof', item: '', nature: 'Timid', evs: { spa: 252, spe: 252 }, moves: ['Flamethrower', 'Dragon Pulse'] }],
  ], ['team 1', 'team 1'], [
    ['move 1', 'move 1'], // Kommo-o uses Flamethrower (damage roll, special)
    ['move 1', 'move 2'], // Kommo-o uses Dragon Pulse -> refutes Choice Band & Choice Scarf
  ], 1);
  const p2Read6 = setsFromLog(game6.observed, 'p2', game6.formatid, { standIn: true, channel: 1 }).sets;
  const r6 = await inferSpreads({ ...game6, sets: [game6.sets[0], p2Read6], known: [true, false], battleDate: '2026-12-20' });
  const c6 = takeCensus().counts;
  assert(r6.complete, `expected complete rebuild for game6, got ${r6.stop}`);
  assert((c6['closed items statically inert by guard'] || 0) > 0, 'expected static guard inertness count > 0');
  assert((c6['closed pure modifiers skipped by matched guard'] || 0) > 0, 'expected matched pure modifier skip count > 0');
  assert(!r6.equipment.get('p2:0').items.includes('Choice Band'), 'Choice Band must be refuted across damage rolls when prefixMatches is true');
  const mon6 = r6.pokemon.find(p => p.id === 'p2:0');
  assert(mon6.contains(game6.sets[1][0].evs, game6.sets[1][0].nature, game6.sets[1][0].ivs), 'real Kommo-o spread must survive');

  // 7. Static guard soundness with type-mutating ability (Pixilate): Sylveon
  // using Hyper Voice (Normal -> Fairy) holding Fairy Feather must keep both
  // Fairy Feather and its real spread.
  const game7 = played('gen9ou', [
    [{ species: 'Dondozo', ability: 'Unaware', item: '', nature: 'Careful', evs: { hp: 252, spd: 252 }, moves: ['Protect', 'Tackle'] }],
    [{ species: 'Sylveon', ability: 'Pixilate', item: 'Fairy Feather', nature: 'Modest', evs: { hp: 252, spa: 252 }, moves: ['Hyper Voice'] }],
  ], ['team 1', 'team 1'], [
    ['move 2', 'move 1'],
  ], 1);
  const p2Read7 = setsFromLog(game7.observed, 'p2', game7.formatid, { standIn: true, channel: 1 }).sets;
  const r7 = await inferSpreads({ ...game7, sets: [game7.sets[0], p2Read7], known: [true, false], battleDate: '2026-12-20' });
  assert(r7.complete, `expected complete rebuild for game7, got ${r7.stop}`);
  assert(r7.equipment.get('p2:0').items.includes('Fairy Feather'), 'Pixilate + Fairy Feather must remain possible');
  const mon7 = r7.pokemon.find(p => p.id === 'p2:0');
  assert(mon7.contains(game7.sets[1][0].evs, game7.sets[1][0].nature, game7.sets[1][0].ivs), 'real Pixilate Sylveon spread must survive');

  // 8. Stage 2B probeCache reuse (and abilityOnly direct probe) + empty-handler
  // and O(1) measure parity under VERIFY_ROWS + VERIFY_PROBES.
  const prevVR = process.env.ENCOREABLE_VERIFY_ROWS;
  const prevVP = process.env.ENCOREABLE_VERIFY_PROBES;
  process.env.ENCOREABLE_VERIFY_ROWS = '1';
  process.env.ENCOREABLE_VERIFY_PROBES = '1';
  try {
    clearCensus();
    const game8 = played('gen9championsou', [
      [
        { species: 'Vaporeon', ability: 'Water Absorb', item: 'Leftovers', nature: 'Calm', evs: { hp: 32, def: 16, spd: 18 }, moves: ['Surf', 'Protect'] },
        { species: 'Corviknight', ability: 'Pressure', nature: 'Impish', evs: { hp: 32, def: 32, spd: 2 }, moves: ['Protect'] },
        ...bench,
      ],
      [
        { species: 'Clefable', ability: 'Unaware', item: '', nature: 'Bold', evs: { hp: 32, def: 32, spd: 2 }, moves: ['Moonblast', 'Protect'] },
        { species: 'Incineroar', ability: 'Intimidate', nature: 'Careful', evs: { hp: 32, spd: 32, def: 2 }, moves: ['Protect'] },
        ...bench,
      ],
    ], ['team 123456', 'team 123456'], [
      ['move 1', 'move 1'],
      ['move 2', 'move 2'],
    ], 1);
    const p2Read8 = setsFromLog(game8.observed, 'p2', game8.formatid, { standIn: true, channel: 1 }).sets;
    const r8 = await inferSpreads({ ...game8, sets: [game8.sets[0], p2Read8], known: [true, false], battleDate: '2026-12-20' });
    const c8 = takeCensus().counts;
    assert(r8.complete, `expected complete rebuild for game8, got ${r8.stop}`);
    assert((c8['closed candidate probes reused from cache'] || 0) > 0, 'expected Stage 2B to reuse Stage 2A candidate probes from cache');
    const eq8 = r8.equipment.get('p2:0');
    assert(eq8.items.includes('') && eq8.abilities.includes('Unaware'), 'real Clefable equipment must survive');
    const mon8 = r8.pokemon.find(p => p.id === 'p2:0');
    assert(mon8.contains(game8.sets[1][0].evs, game8.sets[1][0].nature), 'real Clefable spread must survive');
  } finally {
    if (prevVR === undefined) delete process.env.ENCOREABLE_VERIFY_ROWS; else process.env.ENCOREABLE_VERIFY_ROWS = prevVR;
    if (prevVP === undefined) delete process.env.ENCOREABLE_VERIFY_PROBES; else process.env.ENCOREABLE_VERIFY_PROBES = prevVP;
  }

  // 9. Status-berry, terrain-seed & HP-threshold static guards + exact
  // isGrounded() lookups + cross-slot entry/disable pre-pass:
  // (a) Singles: when paralysis & Electric Terrain occur on undamaged p2:0
  // (holding ''), Cheri Berry, Lum Berry and Electric Seed are NOT treated as
  // inert and ARE refuted, while unmatched Pecha Berry, Grassy Seed and Sitrus
  // Berry remain possible and are statically proved inert in 0 events.
  clearCensus();
  const game9a = played('gen9ou', [
    [{ species: 'Zapdos', ability: 'Pressure', item: '', nature: 'Timid', evs: { hp: 252, spe: 252 }, moves: ['Electric Terrain', 'Thunder Wave'] }],
    [{ species: 'Corviknight', ability: 'Pressure', item: '', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Roost', 'Protect'] }],
  ], ['team 1', 'team 1'], [
    ['move 1', 'move 2'], // Zapdos sets Electric Terrain; Corviknight Protects
    ['move 2', 'move 1'], // Zapdos Thunder Waves Corviknight (paralyzes)
  ], 1, '1,2,3,5');
  const p2Read9a = setsFromLog(game9a.observed, 'p2', game9a.formatid, { standIn: true, channel: 1 }).sets;
  const r9a = await inferSpreads({ ...game9a, sets: [game9a.sets[0], p2Read9a], known: [true, false], battleDate: '2026-12-20' });
  const c9a = takeCensus().counts;
  assert(r9a.complete, `expected complete rebuild for game9a, got ${r9a.stop}`);
  assert((c9a['closed items statically inert by guard'] || 0) > 0, 'expected static guards to prove unmatched berries/seeds inert');
  const eq9a0 = r9a.equipment.get('p2:0');
  assert(!eq9a0.items.includes('Cheri Berry'), 'Cheri Berry must be refuted when p2:0 is paralyzed without curing');
  assert(!eq9a0.items.includes('Lum Berry'), 'Lum Berry must be refuted when p2:0 is paralyzed without curing');
  assert(!eq9a0.items.includes('Electric Seed'), 'Electric Seed must be refuted when Electric Terrain is active without consuming');
  assert(eq9a0.items.includes('Pecha Berry'), 'Pecha Berry must remain possible when only paralysis occurred');
  assert(eq9a0.items.includes('Grassy Seed'), 'Grassy Seed must remain possible when only Electric Terrain occurred');
  assert(eq9a0.items.includes('Sitrus Berry'), 'Sitrus Berry must remain possible on undamaged p2:0');
  assert(r9a.pokemon.find(p => p.id === 'p2:0').contains(game9a.sets[1][0].evs, game9a.sets[1][0].nature, game9a.sets[1][0].ivs), 'real game9a p2:0 spread must survive');

  // (b) Soundness: when p2:0 actually holds Cheri Berry and cures paralysis,
  // Cheri Berry and the real spread survive.
  const game9b = played('gen9ou', [
    [{ species: 'Clefable', ability: 'Unaware', item: '', nature: 'Calm', evs: { hp: 252, spd: 252 }, moves: ['Thunder Wave', 'Protect'] }],
    [{ species: 'Corviknight', ability: 'Pressure', item: 'Cheri Berry', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Drill Peck', 'Protect'] }],
  ], ['team 1', 'team 1'], [
    ['move 1', 'move 1'],
    ['move 2', 'move 2'],
  ], 1);
  const p2Read9b = setsFromLog(game9b.observed, 'p2', game9b.formatid, { standIn: true, channel: 1 }).sets;
  const r9b = await inferSpreads({ ...game9b, sets: [game9b.sets[0], p2Read9b], known: [true, false], battleDate: '2026-12-20' });
  assert(r9b.complete, `expected complete rebuild for game9b, got ${r9b.stop}`);
  assert(r9b.equipment.get('p2:0').items.includes('Cheri Berry'), 'real Cheri Berry must survive');
  assert(r9b.pokemon.find(p => p.id === 'p2:0').contains(game9b.sets[1][0].evs, game9b.sets[1][0].nature, game9b.sets[1][0].ivs), 'real Cheri Berry spread must survive');

  // (c) Doubles with Electric Terrain (calling isGrounded()): Electric Seed,
  // Air Balloon and Assault Vest are refuted across both slots without
  // isGrounded() triggering wildcard 248-item teammate combos.
  const game9c = played('gen9doublesou', [
    [
      { species: 'Clefable', ability: 'Unaware', item: '', nature: 'Calm', evs: { hp: 252, spd: 252 }, moves: ['Calm Mind', 'Protect'] },
      { species: 'Zapdos', ability: 'Pressure', item: '', nature: 'Timid', evs: { hp: 252, spe: 252 }, moves: ['Electric Terrain', 'Protect'] },
    ],
    [
      { species: 'Corviknight', ability: 'Pressure', item: '', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Drill Peck', 'Protect'] },
      { species: 'Hydreigon', ability: 'Levitate', item: '', nature: 'Timid', evs: { spa: 252, spe: 252 }, moves: ['Hyper Voice', 'Protect'] },
    ],
  ], ['team 12', 'team 12'], [
    ['move 1, move 1', 'move 1 1, move 2'], // Zapdos sets Electric Terrain; Hydreigon Protects (refutes Assault Vest)
  ], 1, '1,2,3,5');
  const p2Read9c = setsFromLog(game9c.observed, 'p2', game9c.formatid, { standIn: true, channel: 1 }).sets;
  const r9c = await inferSpreads({ ...game9c, sets: [game9c.sets[0], p2Read9c], known: [true, false], battleDate: '2026-12-20' });
  assert(r9c.complete, `expected complete rebuild for game9c, got ${r9c.stop}`);
  assert(!r9c.equipment.get('p2:0').items.includes('Electric Seed'), 'Electric Seed must be refuted on p2:0 in doubles');
  assert(!r9c.equipment.get('p2:1').items.includes('Electric Seed'), 'Electric Seed must be refuted on p2:1 in doubles');
  assert(!r9c.equipment.get('p2:1').items.includes('Assault Vest'), 'Assault Vest must be refuted on p2:1 after Protect in doubles');
  assert(r9c.pokemon.find(p => p.id === 'p2:0').contains(game9c.sets[1][0].evs, game9c.sets[1][0].nature, game9c.sets[1][0].ivs), 'real game9c p2:0 spread must survive');
  assert(r9c.pokemon.find(p => p.id === 'p2:1').contains(game9c.sets[1][1].evs, game9c.sets[1][1].nature, game9c.sets[1][1].ivs), 'real game9c p2:1 spread must survive');

  // 10. Package 10 static item guards (White Herb, Eject Pack, Adrenaline Orb,
  // Mental Herb, Throat Spray, Room Service, Booster Energy, Utility Umbrella,
  // Leppa Berry, Absorb Bulb, Jaboca/Rowap Berry) + shared-snapshot speed checks:
  // (a) When Intimidate, Taunt and a sound move (Hyper Voice) occur without
  // Trick Room, weather, Paradox abilities, 0-PP moves or damaging hits on
  // p2:0 (holding ''), White Herb, Eject Pack, Adrenaline Orb, Mental Herb and
  // Throat Spray must NOT be treated as inert and must be refuted, while
  // Room Service, Booster Energy, Utility Umbrella, Leppa Berry, Absorb Bulb
  // and Jaboca/Rowap Berry remain possible.
  const game10a = played('gen9ou', [
    [{ species: 'Landorus-Therian', ability: 'Intimidate', item: '', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Taunt', 'Protect'] }],
    [
      { species: 'Clefable', ability: 'Unaware', item: '', nature: 'Bold', evs: { hp: 252, def: 252 }, moves: ['Hyper Voice', 'Protect'] },
      { species: 'Corviknight', ability: 'Pressure', item: '', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Roost'] },
    ],
  ], ['team 1', 'team 12'], [
    ['move 1', 'move 1'], // Intimidate drops Atk; Landorus Taunts Clefable; Clefable uses Hyper Voice (sound)
    ['move 2', 'move 1'],
  ], 1);
  const p2Read10a = setsFromLog(game10a.observed, 'p2', game10a.formatid, { standIn: true, channel: 1 }).sets;
  const r10a = await inferSpreads({ ...game10a, sets: [game10a.sets[0], p2Read10a], known: [true, false], battleDate: '2026-12-20' });
  assert(r10a.complete, `expected complete rebuild for game10a, got ${r10a.stop}`);
  const eq10a0 = r10a.equipment.get('p2:0');
  for (const refutedItem of ['White Herb', 'Eject Pack', 'Adrenaline Orb', 'Mental Herb', 'Throat Spray']) {
    assert(!eq10a0.items.includes(refutedItem), `${refutedItem} must be refuted when its trigger occurred without firing`);
  }
  for (const keptItem of ['Room Service', 'Booster Energy', 'Utility Umbrella', 'Leppa Berry', 'Absorb Bulb', 'Jaboca Berry', 'Rowap Berry']) {
    assert(eq10a0.items.includes(keptItem), `${keptItem} must remain possible when its trigger never occurred`);
  }
  assert(r10a.pokemon.find(p => p.id === 'p2:0').contains(game10a.sets[1][0].evs, game10a.sets[1][0].nature, game10a.sets[1][0].ivs), 'real game10a p2:0 spread must survive');

  // (b) Soundness + VERIFY_ROWS on shared speed snapshots: real White Herb and
  // Mental Herb on p2 survive in a closed-sheet Champions VGC battle.
  const prevVR10 = process.env.ENCOREABLE_VERIFY_ROWS;
  process.env.ENCOREABLE_VERIFY_ROWS = '1';
  try {
    const game10b = played('gen9championsvgc2026regmd', [
      [
        { species: 'Incineroar', ability: 'Intimidate', item: '', nature: 'Careful', evs: { hp: 32, spd: 32, def: 2 }, moves: ['Taunt', 'Protect'] },
        { species: 'Rillaboom', ability: 'Overgrow', item: '', nature: 'Adamant', evs: { hp: 32, atk: 32, spe: 2 }, moves: ['Protect', 'Wood Hammer'] },
        ...bench,
      ],
      [
        { species: 'Garchomp', ability: 'Rough Skin', item: 'White Herb', nature: 'Jolly', evs: { atk: 32, spe: 32, hp: 2 }, moves: ['Earthquake', 'Protect'] },
        { species: 'Sylveon', ability: 'Cute Charm', item: 'Mental Herb', nature: 'Modest', evs: { hp: 32, spa: 32, spe: 2 }, moves: ['Hyper Voice', 'Protect'] },
        ...bench,
      ],
    ], ['team 1234', 'team 1234'], [
      ['move 1 2, move 1', 'move 2, move 1'],
    ], 1);
    const p2Read10b = setsFromLog(game10b.observed, 'p2', game10b.formatid, { standIn: true, channel: 1 }).sets;
    const r10b = await inferSpreads({ ...game10b, sets: [game10b.sets[0], p2Read10b], known: [true, false], battleDate: '2026-12-20' });
    assert(r10b.complete, `expected complete rebuild for game10b, got ${r10b.stop}`);
    assert(r10b.equipment.get('p2:0').items.includes('White Herb'), 'real White Herb must survive');
    assert(r10b.equipment.get('p2:1').items.includes('Mental Herb'), 'real Mental Herb must survive');
    assert(r10b.pokemon.find(p => p.id === 'p2:0').contains(game10b.sets[1][0].evs, game10b.sets[1][0].nature), 'real game10b p2:0 spread must survive');
    assert(r10b.pokemon.find(p => p.id === 'p2:1').contains(game10b.sets[1][1].evs, game10b.sets[1][1].nature), 'real game10b p2:1 spread must survive');
  } finally {
    if (prevVR10 === undefined) delete process.env.ENCOREABLE_VERIFY_ROWS;
    else process.env.ENCOREABLE_VERIFY_ROWS = prevVR10;
  }

  // 11. Package 11 static guards (Mirror Herb, Rocky Helmet, Punching Glove,
  // Safety Goggles) + moveChange shifted tables:
  // (a) Calm Mind + Seismic Toss (contact, fixed damage) against Corviknight
  // (holding ''): Mirror Herb and Rocky Helmet must NOT be treated as inert
  // and must be refuted, while Punching Glove and Safety Goggles remain
  // possible (statically proved inert).
  const game11a = played('gen9ou', [
    [{ species: 'Blissey', gender: 'F', ability: 'Natural Cure', item: '', nature: 'Calm', evs: { hp: 252, spd: 252 }, moves: ['Calm Mind', 'Seismic Toss'] }],
    [{ species: 'Corviknight', ability: 'Pressure', item: '', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Protect', 'Roost'] }],
  ], ['team 1', 'team 1'], [
    ['move 1', 'move 1'], // Calm Mind boosts p1:0 SpA/SpD -> refutes Mirror Herb
    ['move 2', 'move 2'], // Seismic Toss contacts p2:0 -> refutes Rocky Helmet
  ], 1);
  const p2Read11a = setsFromLog(game11a.observed, 'p2', game11a.formatid, { standIn: true, channel: 1 }).sets;
  const r11a = await inferSpreads({ ...game11a, sets: [game11a.sets[0], p2Read11a], known: [true, false], battleDate: '2026-12-20' });
  assert(r11a.complete, `expected complete rebuild for game11a, got ${r11a.stop}`);
  const eq11a = r11a.equipment.get('p2:0');
  assert(!eq11a.items.includes('Mirror Herb'), 'Mirror Herb must be refuted after foe Calm Mind');
  assert(!eq11a.items.includes('Rocky Helmet'), 'Rocky Helmet must be refuted after contact Seismic Toss');
  assert(eq11a.items.includes('Punching Glove'), 'Punching Glove must remain possible when p2:0 never used a punching move');
  assert(eq11a.items.includes('Safety Goggles'), 'Safety Goggles must remain possible without powder/sandstorm/hail');
  assert(r11a.pokemon.find(p => p.id === 'p2:0').contains(game11a.sets[1][0].evs, game11a.sets[1][0].nature, game11a.sets[1][0].ivs), 'real game11a p2:0 spread must survive');

  // (b) Poison Powder against Corviknight (holding ''): Safety Goggles must
  // NOT be treated as inert and must be refuted, while Mirror Herb, Rocky
  // Helmet and Punching Glove remain possible.
  const game11b = played('gen9ou', [
    [{ species: 'Venusaur', ability: 'Overgrow', item: '', nature: 'Modest', evs: { hp: 252, spa: 252 }, moves: ['Poison Powder', 'Protect'] }],
    [{ species: 'Corviknight', ability: 'Pressure', item: '', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Roost', 'Protect'] }],
  ], ['team 1', 'team 1'], [
    ['move 1', 'move 1'], // Poison Powder hits Corviknight -> refutes Safety Goggles
  ], 1);
  const p2Read11b = setsFromLog(game11b.observed, 'p2', game11b.formatid, { standIn: true, channel: 1 }).sets;
  const r11b = await inferSpreads({ ...game11b, sets: [game11b.sets[0], p2Read11b], known: [true, false], battleDate: '2026-12-20' });
  assert(r11b.complete, `expected complete rebuild for game11b, got ${r11b.stop}`);
  const eq11b = r11b.equipment.get('p2:0');
  assert(!eq11b.items.includes('Safety Goggles'), 'Safety Goggles must be refuted after Poison Powder hits');
  for (const keptItem of ['Mirror Herb', 'Rocky Helmet', 'Punching Glove']) {
    assert(eq11b.items.includes(keptItem), `${keptItem} must remain possible when its trigger never occurred`);
  }
  assert(r11b.pokemon.find(p => p.id === 'p2:0').contains(game11b.sets[1][0].evs, game11b.sets[1][0].nature, game11b.sets[1][0].ivs), 'real game11b p2:0 spread must survive');
};
