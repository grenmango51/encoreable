'use strict';

// Two ordinary hits from the same Pokémon, with a Speed floor from the order
// of the moves. The defender's bulk can demand more Attack and Special Attack
// together than the attacker can spend.
const member = (species, ability, moves, evs = {}) => ({
  name: species, species, ability, moves, evs, gender: 'M', nature: 'Hardy', level: 50,
});
const teams = [
  [
    member('Dragonite', 'Inner Focus', ['Dragon Claw', 'Dragon Pulse'], { atk: 25, spa: 25, spe: 16 }),
    member('Torkoal', 'Shell Armor', ['Iron Defense']),
    member('Pelipper', 'Keen Eye', ['Protect']),
    member('Raichu', 'Static', ['Protect']),
    member('Gengar', 'Cursed Body', ['Protect']),
    member('Clefable', 'Cute Charm', ['Protect']),
  ],
  [
    member('Arcanine', 'Justified', ['Sunny Day']),
    member('Slowbro', 'Oblivious', ['Iron Defense']),
    member('Gyarados', 'Moxie', ['Protect']),
    member('Pikachu', 'Static', ['Protect']),
    member('Alakazam', 'Inner Focus', ['Protect']),
    member('Snorlax', 'Gluttony', ['Protect']),
  ],
];

const mixedHits = {
  id: 'mixed-hits',
  teams,
  turns: [
    ['move 1 1, move 1', 'move 1, move 1'],
    ['move 2 1, move 1', 'move 1, move 1'],
  ],
  // Change only one spread at a time around the planted teams.
  candidates: [
    { 'p1:0': { atk: 25, spa: 25, spe: 14 } },
    { 'p1:0': { atk: 24, spa: 25, spe: 16 } },
    { 'p1:0': { atk: 20, spa: 30, spe: 16 } },
    { 'p1:0': { atk: 18, spa: 32, spe: 16 } },
    { 'p2:0': { hp: 2, def: 2, spd: 2 } },
    { 'p2:0': { hp: 0, def: 8, spd: 8 } },
    { 'p2:0': { hp: 0, def: 16, spd: 16 } },
  ],
  // The key survives either hit by itself. With both, the attacker's
  // Attack and Special Attack cannot fit beside the observed Speed.
  excludedProjection: { 'p2:0': { def: 9, spd: 18 } },
  projectionSlice: { 'p1:0': { atk: [0, 18, 24, 25, 32], spa: [0, 18, 24, 25, 32] } },
  jointMatch: { 'p1:0': { atk: 24, spa: 25, spe: 16 }, 'p2:0': { hp: 2, def: 2, spd: 2 } },
};

const sharedDamageTeams = [
  [
    member('Conkeldurr', 'Guts', ['Drain Punch'], { hp: 16, atk: 26, def: 8, spe: 16 }),
    ...teams[0].slice(1),
  ],
  [
    member('Arcanine', 'Justified', ['Extreme Speed'], { hp: 18, atk: 26, def: 20, spe: 2 }),
    ...teams[1].slice(1),
  ],
];

const sharedDamageTurn = [['move 1 1, move 1', 'move 1 1, move 1']];
const metagross = { ...member('Metagross', 'Clear Body', ['Iron Defense']), gender: 'N' };
const keyedDamageTeams = [
  [
    { ...sharedDamageTeams[0][1], moves: ['Body Press'], evs: { def: 26 } },
    sharedDamageTeams[0][2],
    sharedDamageTeams[0][0],
    ...sharedDamageTeams[0].slice(3),
  ],
  [
    { ...sharedDamageTeams[1][0], moves: ['Sunny Day'], evs: { hp: 15, def: 12 } },
    metagross,
    ...sharedDamageTeams[1].slice(2),
  ],
];
const linkedDefenceTeams = [
  [
    { ...keyedDamageTeams[0][0], moves: ['Body Press', 'Facade'], evs: { atk: 25, def: 25, spe: 16 } },
    { ...keyedDamageTeams[0][1], moves: ['Roost'] },
    ...keyedDamageTeams[0].slice(2),
  ],
  [
    keyedDamageTeams[1][0],
    member('Garganacl', 'Purifying Salt', ['Iron Defense']),
    ...keyedDamageTeams[1].slice(2),
  ],
];
const firstDefenceTurn = ['move 1 1, move 1', 'move 1, move 1'];

module.exports = [mixedHits, {
  id: 'special-hit',
  teams,
  turns: [['move 2 1, move 1', 'move 1, move 1']],
  candidates: mixedHits.candidates,
}, {
  id: 'shared-damage',
  formatid: 'gen9championsvgc2026regmd',
  teams: sharedDamageTeams,
  turns: sharedDamageTurn,
  candidates: [],
  cutoffLink: { kind: '-heal', stat: 'hp' },
  // Each display separately allows this team. Their damage amounts disagree.
  excludedPair: { 'p1:0': { hp: 12 }, 'p2:0': { def: 4 } },
  drawLimit: 4096,
}, {
  id: 'linked-hp-budget',
  formatid: 'gen9championsvgc2026regmd',
  teams: [
    [
      { ...sharedDamageTeams[0][0], evs: { hp: 14, atk: 26, spe: 26 } },
      ...sharedDamageTeams[0].slice(1),
    ],
    [
      sharedDamageTeams[1][0],
      metagross,
      ...sharedDamageTeams[1].slice(2),
    ],
  ],
  turns: sharedDamageTurn,
  candidates: [],
  // Conkeldurr moves ahead of Metagross. The target's bulk requires more
  // HP and Attack from Conkeldurr than it can spend beside that Speed.
  excludedSpreads: [{ 'p2:0': { hp: 20, atk: 14, def: 30, spe: 2 } }],
  partnerSlices: { 'p2:0': { 'p1:0': { hp: [0, 14, 20, 32], atk: [0, 26, 32], spe: [0, 26, 32] } } },
  auditPartnerSlices: {
    'p2:0': { 'p1:0': { hp: [0, 12, 14, 16, 20, 32], atk: [0, 24, 26, 28, 32], def: [0, 8, 32], spe: [0, 24, 26, 28, 32] } },
  },
  drawLimit: 4096,
}, {
  id: 'keyed-damage',
  formatid: 'gen9championsvgc2026regmd',
  teams: keyedDamageTeams,
  turns: [['move 1 1, move 1', 'move 1, move 1']],
  candidates: [],
  cutoffLink: { kind: '-damage', stat: 'def' },
  // Both spreads fit in isolation. Torkoal hits this Arcanine too hard.
  excludedPair: { 'p1:0': { def: 32 }, 'p2:0': {} },
  excludedBy: 'def',
}, {
  id: 'linked-defence-budget',
  formatid: 'gen9championsvgc2026regmd',
  teams: linkedDefenceTeams,
  turns: [firstDefenceTurn, ['move 2 1, move 1', 'move 1, move 1']],
  candidates: [],
  // Torkoal goes before Garganacl. Both targets require more points than
  // Torkoal has left after Speed. At 9 HP, the separate minima still fit.
  excludedSpreads: [
    { 'p2:0': { hp: 8, def: 32 } },
    { 'p2:0': { hp: 9, def: 32 } },
    // Neither hit alone rules this out. No defender key completes both.
    { 'p1:0': { def: 30, spe: 16 } },
  ],
  partnerSlices: {
    'p2:0': { 'p1:0': { atk: [0, 25, 32], def: [0, 25, 32], spe: [0, 16, 32] } },
    'p1:0': { 'p2:0': { hp: [0, 8, 9, 15, 16, 24, 32], def: [0, 8, 12, 16, 24, 32] } },
  },
  auditPartnerSlices: {
    'p2:0': { 'p1:0': { atk: [0, 12, 24, 25, 26, 32], def: [0, 9, 24, 25, 26, 32], spe: [0, 12, 16, 18, 32] } },
    'p1:0': { 'p2:0': { hp: null, def: null } },
  },
  // The individual Attack and Defence minima require different HP values
  // between the two hits.
  excludedPair: { 'p1:0': { atk: 12, def: 9, spe: 16 }, 'p2:0': { hp: 16, def: 16 } },
  excludedBy: 'def',
  drawLimit: 4096,
}, {
  id: 'consecutive-damage',
  formatid: 'gen9championsvgc2026regmd',
  teams: [
    [{ ...linkedDefenceTeams[0][0], moves: ['Body Press'] }, ...linkedDefenceTeams[0].slice(1)],
    linkedDefenceTeams[1],
  ],
  turns: [firstDefenceTurn, firstDefenceTurn],
  candidates: [],
  jointMatch: { 'p1:0': { spe: 16 }, 'p2:0': {} },
  // Both hits are possible separately, but they require different exact HP
  // values at the first display for this pair of spreads.
  excludedPair: { 'p1:0': { spe: 16 }, 'p2:0': { hp: 32 } },
  excludedBy: 'def',
  drawLimit: 4096,
}];

// A slice fixes each stat it does not name to the planted allocation. The
// multidimensional grids cover the legal corners and put extra points near
// the planted allocations. null exhausts a stat from 0 to 32.
const grid = [0, 8, 15, 16, 17, 24, 32];
const budgetGrid = [0, 16, 24, 25, 26, 32];
const bulk = { hp: grid, def: grid };
const specialBulk = { hp: grid, spd: grid };
const spreadBulk = { hp: [0, 16, 32], spd: [0, 16, 32] };
const bulkCorners = { hp: [0, 15, 16, 17, 32], def: [0, 16, 32] };
const mixedBulk = { hp: grid, def: grid, spd: [0, 14, 16, 32] };
const idle = 'move 1';
const hit1 = 'move 1 1';
const hit2 = 'move 1 2';
const secondHit = 'move 2 1';
const turn = (a = hit1, b = idle, c = idle, d = idle) => [`${a}, ${b}`, `${c}, ${d}`];
const arcanine = member('Arcanine', 'Justified', ['Sunny Day', 'Extreme Speed'], { hp: 16, atk: 20, def: 16, spd: 14 });
const dragonite = member('Dragonite', 'Inner Focus', ['Dragon Claw', 'Dragon Pulse', 'Dragon Dance'], { atk: 25, spa: 25, spe: 16 });
const torkoal = teams[0][1];
const slowbro = teams[1][1];
const moves = (set, ...list) => ({ ...set, moves: list });
const item = (set, name) => ({ ...set, item: name });
const withEvs = (set, evs) => ({ ...set, evs });

function auditFixture(id, leads, turns, auditSlice, extra = {}) {
  const { spectator = false, ...options } = extra;
  return {
    id,
    formatid: 'gen9championsvgc2026regmd',
    teams: leads.map((lead, s) => [
      ...lead,
      ...[...teams[s].slice(2), ...teams[1 - s]].filter(set => !lead.some(active => active.species === set.species)).slice(0, 4),
    ]),
    turns,
    auditSlice,
    known: spectator ? [false, false] : [true, false],
    channel: spectator ? 0 : 1,
    drawLimit: 8192,
    ...options,
  };
}

const solo = (id, attacker, defender, turns, stats, extra) => (
  auditFixture(id, [[attacker, torkoal], [defender, slowbro]], turns, { 'p2:0': stats }, extra)
);
const both = (id, attackers, defenders, turns, slice, extra) => (
  auditFixture(id, [attackers, defenders], turns, slice, { ...extra, spectator: true })
);
const conkeldurr = sharedDamageTeams[0][0];
const repeated = [turn(), turn()];
const mixed = [turn(), turn(secondHit)];
const snorlax = withEvs(moves(teams[1][5], 'Amnesia'), { hp: 16, def: 24 });
const substitute = withEvs(moves(arcanine, 'Substitute', 'Sunny Day'), { hp: 16, def: 16, spd: 14, spe: 8 });
const burnSetter = moves(torkoal, 'Will-O-Wisp', 'Iron Defense');
const burnPartner = withEvs(slowbro, { spe: 8 });
const body = withEvs(moves(torkoal, 'Body Press', 'Facade'), { atk: 25, def: 25, spe: 16 });
const arcanineSupport = moves(arcanine, 'Sunny Day');
const garganacl = linkedDefenceTeams[1][1];
const water = member('Blastoise', 'Torrent', ['Water Spout', 'Muddy Water'], { hp: 16, spa: 32, spe: 18 });
const gleam = member('Clefable', 'Cute Charm', ['Dazzling Gleam'], { spa: 32, spe: 18 });
const shellPartner = member('Torkoal', 'Shell Armor', ['Iron Defense']);
const samurott = member('Samurott', 'Shell Armor', ['Swords Dance'], { hp: 16, def: 16, spd: 16 });
const waterTarget = withEvs(dragonite, { hp: 16, atk: 16, spd: 16 });
const sandSetter = moves(torkoal, 'Sandstorm');
const goodra = member('Goodra-Hisui', 'Shell Armor', ['Facade', 'Dragon Pulse']);
const falinks = { ...member('Falinks', 'Battle Armor', ['Sunny Day']), gender: 'N' };
const nightShade = moves(teams[0][4], 'Night Shade');
const healPulse = moves(slowbro, 'Heal Pulse', 'Calm Mind');
const roost = moves(teams[0][2], 'Roost');
const firstAlly = 'move 1 -1';
const narrowBulk = turn('move 3', hit1, idle, firstAlly);
const guardedGoodra = moves(goodra, 'Facade', 'Dragon Pulse', 'Protect');
const shadeSetup = moves(nightShade, 'Night Shade', 'Nasty Plot');

module.exports.audit = [
  solo('solo-multi-turn', dragonite, arcanineSupport, repeated, { hp: null, def: [0, 16, 32] }, {
    excludedSpreads: [{ 'p2:0': { hp: 32, def: 32 } }],
  }),
  solo('solo-mixed-hits', dragonite, arcanineSupport, mixed, mixedBulk),
  solo('solo-recoil', moves(arcanine, 'Flare Blitz'), withEvs(moves(dragonite, 'Roost'), { hp: 16, def: 16 }), [turn()], bulk, { shows: [/\|\[from\] Recoil$/] }),
  solo('solo-drain', conkeldurr, arcanine, [turn(hit1, idle, secondHit)], bulk, { shows: [/^\|-heal\|.*\|\[from\] drain/] }),
  solo('solo-leftovers', dragonite, item(arcanineSupport, 'Leftovers'), repeated, bulk, { shows: [/^\|-heal\|.*\|\[from\] item: Leftovers$/] }),
  auditFixture('solo-burn', [[dragonite, burnSetter], [snorlax, burnPartner]],
    [turn(hit1, hit1), turn(hit1, 'move 2')], { 'p2:0': bulk }, { shows: [/^\|-damage\|p2a:.*\|\[from\] brn$/] }),
  auditFixture('solo-sandstorm', [[dragonite, sandSetter], [moves(arcanine, 'Agility'), slowbro]], repeated, { 'p2:0': bulk }, { shows: [/^\|-damage\|p2a:.*\|\[from\] Sandstorm$/] }),
  solo('solo-multi-hit', withEvs(moves(dragonite, 'Scale Shot'), { atk: 8 }), arcanineSupport, [turn()], bulk, { seed: '1,2,3,5', shows: [/^\|-hitcount\|p2a:.*\|[2-5]$/] }),
  solo('solo-substitute', dragonite, substitute, [turn(), turn(secondHit, idle, 'move 2')], { hp: [0, 16, 32], def: [0, 16, 32], spd: [0, 14, 32] }, { shows: [/^\|-end\|p2a:.*\|Substitute$/] }),
  auditFixture('solo-body-press', [[body, teams[0][2]], [arcanineSupport, slowbro]], [turn()], { 'p2:0': bulk }),
  solo('solo-foul-play', member('Sableye', 'Stall', ['Foul Play']), arcanineSupport, [turn()],
    { hp: grid, atk: budgetGrid, def: [0, 16, 32] }),
  auditFixture('solo-gyro-ball', [[moves(metagross, 'Gyro Ball'), torkoal], [arcanineSupport, slowbro]], [turn()],
    { 'p2:0': { hp: grid, def: [0, 16, 32], spe: grid } }),
  solo('solo-focus-sash', member('Tyranitar', 'Unnerve', ['Crunch']),
    item(member('Alakazam', 'Inner Focus', ['Calm Mind']), 'Focus Sash'), [turn()], bulk, { shows: [/^\|-enditem\|p2a:.*\|Focus Sash$/] }),
  solo('solo-sturdy', member('Rotom-Heat', 'Levitate', ['Overheat']), member('Skarmory', 'Sturdy', ['Iron Defense']),
    [turn()], specialBulk, { shows: [/^\|-ability\|p2a:.*\|Sturdy\b/] }),
  solo('solo-sitrus', withEvs(dragonite, { atk: 32, spe: 24 }), item(withEvs(arcanineSupport, { hp: 12, def: 8 }), 'Sitrus Berry'),
    repeated, bulk, { shows: [/^\|-enditem\|p2a:.*\|Sitrus Berry\|\[eat\]$/] }),
  solo('solo-pain-split', member('Mimikyu', 'Disguise', ['Shadow Claw', 'Pain Split'], { atk: 24 }),
    arcanineSupport, mixed, bulk, { shows: [/^\|-sethp\|p2a:.*\|\[from\] move: Pain Split/] }),
  auditFixture('solo-water-spout', [[water, torkoal], [moves(waterTarget, 'Extreme Speed'), moves(slowbro, 'Protect')]],
    [turn(idle, idle, hit1, idle)], { 'p2:0': spreadBulk }, { drawLimit: 4096 }),
  auditFixture('solo-spread-move', [[gleam, slowbro], [samurott, shellPartner]],
    [turn(idle)], { 'p2:0': spreadBulk }, { drawLimit: 16384, shows: [/^\|-damage\|p2a:/, /^\|-damage\|p2b:/] }),
  solo('solo-stat-boost', dragonite, arcanineSupport, [turn('move 3'), turn()], bulk),
  solo('solo-speed-budget', withEvs(dragonite, { atk: 32, spe: 16 }), arcanineSupport, repeated,
    { hp: grid, def: [0, 16, 32], spe: grid }),
  both('spectator-mutual-hits', [conkeldurr, torkoal], [arcanine, slowbro],
    [turn(hit1, idle, secondHit)], { 'p1:0': { hp: grid }, 'p2:0': { atk: budgetGrid, def: [0, 16, 32] } }),
  both('spectator-two-defenders', [dragonite, torkoal], [arcanineSupport, slowbro],
    [turn(), turn(hit2)], { 'p1:0': { atk: budgetGrid }, 'p2:0': { def: grid }, 'p2:1': { def: [0, 16, 32] } }),
  both('spectator-two-defenders-mixed', [dragonite, torkoal], [arcanineSupport, slowbro],
    [turn(), turn('move 2 2')], { 'p1:0': { atk: budgetGrid, spa: budgetGrid }, 'p2:1': { spd: [0, 16, 32] } }),
  both('spectator-two-attackers', [dragonite, moves(torkoal, 'Flamethrower')], [arcanineSupport, slowbro],
    [turn(hit1, hit1)], { 'p1:0': { atk: budgetGrid }, 'p1:1': { spa: grid }, 'p2:0': { hp: [0, 16, 32] } }),
  both('spectator-nonconsecutive-leftovers', [dragonite, torkoal], [item(arcanineSupport, 'Leftovers'), slowbro],
    [turn(), turn('move 3'), turn()], { 'p1:0': { atk: budgetGrid }, 'p2:0': bulkCorners }),
  both('spectator-nonconsecutive-burn', [dragonite, burnSetter], [snorlax, burnPartner],
    [turn(hit1, hit1), turn('move 3', 'move 2'), turn(hit1, 'move 2')], { 'p1:0': { atk: budgetGrid }, 'p2:0': bulkCorners },
    { shows: [/^\|-damage\|p2a:.*\|\[from\] brn$/] }),
  both('spectator-interleaved-hit', [withEvs(moves(dragonite, 'Dragon Claw', 'Dragon Pulse', 'Roost'), { atk: 8, spa: 25, spe: 16 }), moves(torkoal, 'Iron Defense', 'Clear Smog')],
    [arcanineSupport, slowbro], [turn(), turn('move 3', secondHit), turn()],
    { 'p1:0': { atk: [0, 8, 16, 32] }, 'p1:1': { spa: [0, 16, 32] }, 'p2:0': { hp: [0, 16, 32], def: [0, 16, 32] } }, { drawLimit: 1024 }),
  both('spectator-speed-budget', [withEvs(dragonite, { atk: 25, spa: 25, spe: 16 }), torkoal],
    [moves(withEvs(arcanine, { def: 16, spd: 16, spe: 0 }), 'Sunny Day'), slowbro], mixed,
    { 'p1:0': { atk: [0, 25, 32], spa: [0, 25, 32], spe: [0, 16, 32] }, 'p2:0': { spe: [0, 16, 32] } }, { drawLimit: 1024 }),
  both('spectator-attacker-pair', [dragonite, torkoal], [arcanineSupport, slowbro], mixed,
    { 'p1:0': { atk: null, spa: budgetGrid } }),
  both('spectator-nonconsecutive-drain', [moves(conkeldurr, 'Drain Punch', 'Focus Energy'), torkoal], [withEvs(arcanine, { hp: 24, def: 24, atk: 16 }), slowbro],
    [turn(hit1, idle, secondHit), turn('move 2', idle, secondHit), turn(hit1, idle, secondHit)],
    { 'p1:0': { hp: grid, atk: budgetGrid }, 'p2:0': { def: [0, 16, 32] } }),
  both('spectator-nonconsecutive-recoil', [moves(arcanine, 'Double-Edge', 'Sunny Day'), torkoal],
    [withEvs(moves(dragonite, 'Roost'), { hp: 16, def: 16 }), slowbro], [turn(), turn('move 2'), turn()],
    { 'p1:0': { hp: grid, atk: budgetGrid }, 'p2:0': { hp: [0, 16, 32] } }, { drawLimit: 2048 }),
  both('spectator-body-press-facade', [body, teams[0][2]], [arcanineSupport, garganacl],
    [turn(), turn(hit2), turn(secondHit)], { 'p1:0': { atk: budgetGrid, def: budgetGrid }, 'p2:0': { hp: [0, 16, 32] } }),
  both('spectator-substitute', [dragonite, torkoal], [substitute, slowbro],
    [turn(), turn(secondHit, idle, 'move 2')], { 'p1:0': { atk: budgetGrid }, 'p2:0': bulkCorners }),
  // Night Shade narrows Samurott's max HP. Heal Pulse fills it after Facade
  // so the two outgoing links share a defender key across a full-HP boundary.
  both('spectator-reciprocal-projection',
    [withEvs(guardedGoodra, { atk: 32, spa: 32 }), shadeSetup],
    [withEvs(moves(samurott, 'Rain Dance', 'Brick Break'), { hp: 16, def: 16, spd: 16, atk: 16 }), healPulse],
    [narrowBulk, turn(hit1, 'move 2', secondHit, firstAlly), turn(secondHit, 'move 2', idle, 'move 2')],
    { 'p1:0': { atk: [0, 24, 32], spa: [0, 24, 32] }, 'p2:0': { def: [0, 16, 32], spd: [0, 16] } },
    { drawLimit: 4096, shows: [/^\|-heal\|p2a:.*\|100\/100/] }),
  // Goodra must go before Falinks and find enough points for both hits. A
  // faster and bulkier Falinks forces Hasty Goodra to spe >= 30 (121 vs 120),
  // leaving at most 36 points for both offenses with zero speed ties.
  both('spectator-speed-damage-coupling',
    [{ ...withEvs(guardedGoodra, { atk: 23, spa: 23, spe: 20 }), nature: 'Hasty' }, shadeSetup],
    [withEvs(falinks, { spe: 12 }), healPulse],
    [narrowBulk, turn(hit1, 'move 2', idle, firstAlly), turn(secondHit, 'move 2', idle, 'move 2')],
    { 'p1:0': { atk: [8, 14, 23, 32], spa: [14, 23, 32], spe: [20, 30, 32] }, 'p2:0': { spe: [12, 18, 25] } },
    {
      drawLimit: 2048,
      excludedSpreads: [{ 'p2:0': { hp: 2, def: 12, spd: 16, spe: 25 } }],
      partnerSlices: { 'p2:0': { 'p1:0': { atk: [0, 14, 23, 32], spa: [0, 14, 23, 32], spe: [20, 29, 30, 32] } } },
    }),
  // Gardevoir heals before Falinks sets sun. Goodra attacks before Gardevoir
  // on the next two turns, when Falinks uses Helping Hand at higher priority.
  // A faster Falinks (120) forces Hasty Goodra to spe >= 30 (121) through
  // Gardevoir, leaving too few points for both hits against the bulkier spread.
  both('spectator-shared-speed-witness',
    [{ ...withEvs(guardedGoodra, { atk: 23, spa: 23, spe: 20 }), nature: 'Hasty' }, shadeSetup],
    [withEvs(moves(falinks, 'Sunny Day', 'Helping Hand'), { spe: 12 }),
      member('Gardevoir', 'Synchronize', ['Heal Pulse', 'Calm Mind'], { spe: 9 })],
    [narrowBulk, turn(hit1, 'move 2', 'move 2 -2', firstAlly), turn(secondHit, 'move 2', 'move 2 -2', 'move 2')],
    {
      'p1:0': { atk: [0, 23, 32], spa: [0, 14, 23], spe: [20, 32] },
      'p2:0': { spe: [12, 25] },
      'p2:1': { spe: [9, 22] },
    },
    {
      drawLimit: 2048,
      excludedSpreads: [{ 'p2:0': { hp: 2, def: 12, spd: 16, spe: 25 } }],
      partnerSlices: {
        'p2:0': {
          'p1:0': { atk: [0, 14, 23, 32], spa: [0, 14, 23, 32], spe: [20, 30, 32] },
          'p2:1': { spe: [9, 22, 24] },
        },
      },
      shows: [/^\|-heal\|p2a:.*\|100\/100/, /^\|move\|p2a:.*\|Helping Hand\|p2b:/],
    }),
  // The damage displays share an HP path through an intervening item heal.
  both('spectator-leftovers-window', [dragonite, roost],
    [item(withEvs(torkoal, { hp: 16, def: 16 }), 'Leftovers'), slowbro], repeated,
    { 'p1:0': { atk: [0, 16, 24, 25, 26] }, 'p2:0': bulkCorners },
    { drawLimit: 2048, shows: [/^\|-heal\|p2a:.*\|\[from\] item: Leftovers$/] }),
  // Night Shade gives Eruption a source-HP gate. Protect keeps the second
  // target from adding another damage roll.
  both('spectator-source-hp-eruption', [withEvs(moves(torkoal, 'Eruption'), { hp: 16, spa: 24 }), nightShade],
    [withEvs(moves(goodra, 'Sunny Day'), { hp: 8, spd: 16 }), moves(slowbro, 'Protect')],
    [turn(idle, firstAlly)], { 'p1:0': { hp: [0, 12, 16, 17, 20, 32], spa: [0, 24, 32] }, 'p2:0': { spd: [0, 16, 32] } },
    { drawLimit: 4096, shows: [/^\|-damage\|p1a:/, /^\|-damage\|p2a:/, /^\|-activate\|p2b:.*\|move: Protect$/] }),
  // The planted Spe is at the four-times threshold. One point less changes
  // the base power, so projecting Special Attack and Speed separately is lossy.
  both('spectator-electro-ball-pair-rows', [withEvs(moves(teams[0][3], 'Electro Ball'), { spa: 24, spe: 30 }), roost],
    [withEvs(torkoal, { hp: 16, spd: 26 }), slowbro], [turn()],
    { 'p1:0': { spa: [0, 20, 24, 32], spe: [0, 28, 29, 30, 31, 32] }, 'p2:0': { spe: [0, 1, 16] } }, { drawLimit: 512 }),
  // Two low-Attack Brick Breaks cannot break this Substitute. Either hit
  // could be the low roll in a chain with a stronger hit from another spread.
  both('spectator-repeated-substitute',
    [withEvs(moves(teams[0][3], 'Brick Break', 'Light Screen'), { atk: 24 }), roost],
    [withEvs(moves(torkoal, 'Substitute', 'Amnesia'), { hp: 24, def: 16 }), slowbro],
    [turn('move 2'), turn(hit1, idle, 'move 2'), turn(hit1, idle, 'move 2')],
    { 'p1:0': { atk: [0, 8, 16, 24, 32] }, 'p2:0': { hp: [0, 16, 24, 32], def: [0, 16, 32] } },
    {
      drawLimit: 2048, excludedPair: { 'p1:0': {}, 'p2:0': { hp: 32, def: 32 } }, excludedBy: 'atk',
      shows: [/^\|-activate\|p2a:.*\|move: Substitute\|\[damage\]$/, /^\|-end\|p2a:.*\|Substitute$/],
    }),
  // Both defenders draw from the same Attack, Special Attack and Speed
  // budget. The bulkier corners ask for more of that budget on both arms.
  both('spectator-outgoing-star', [withEvs(goodra, { atk: 20, spa: 19, spe: 27 }), torkoal],
    [withEvs(falinks, { spe: 10 }), withEvs(samurott, {})], [turn(), turn('move 2 2')],
    { 'p1:0': { atk: [12, 20, 27], spa: [12, 19, 27] }, 'p2:0': { def: [0, 8, 16] }, 'p2:1': { spd: [0, 8, 16] } },
    {
      drawLimit: 2048, shows: [/^\|-damage\|p2a:/, /^\|-damage\|p2b:/],
      candidates: [{ 'p2:0': { hp: 8, def: 8, spe: 10 }, 'p2:1': { hp: 8, spd: 8 } }],
    }),
  // Venusaur's own HP history depends on physical recoil and special
  // drain, with a fixed-damage hit before each.
  both('spectator-multi-stat-backward',
    [member('Venusaur', 'Chlorophyll', ['Double-Edge', 'Giga Drain'], { hp: 12, atk: 24, spa: 24 }), slowbro],
    [withEvs(torkoal, { hp: 16, def: 16, spd: 16 }), nightShade], [turn(hit1, idle, idle, hit1), turn(secondHit, idle, idle, hit1)],
    { 'p1:0': { hp: [0, 12, 24, 32], atk: [0, 16, 24, 32], spa: [0, 16, 24, 32] } },
    { drawLimit: 2048, shows: [/^\|-damage\|p1a:.*\|\[from\] Recoil$/, /^\|-heal\|p1a:.*\|\[from\] drain/] }),
];
