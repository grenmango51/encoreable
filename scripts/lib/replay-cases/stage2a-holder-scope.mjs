import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { setsFromLog } from '../replay-source.mjs';

export default async ({ played }) => {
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
};
