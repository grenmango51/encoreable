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

// The tied attackers draw an order before Thunderbolt reaches the hidden redirect.
module.exports.closedRestore = auditFixture('closed-restore-redirect', [
  [moves(teams[0][4], 'Thunderbolt'), withEvs(moves(dragonite, 'Thunderbolt'), { spe: 30 })],
  [slowbro, withEvs(moves(teams[0][3], 'Nasty Plot'), { spe: 1 })],
], [turn(hit2, hit2)], null, {
  formatid: 'gen9championsvgc2026regmd@@@!! Picked Team Size = 3',
  preview: ['team 125', 'team 125'],
  drawLimit: 256,
  hidden: { side: 1, slot: 1, patch: { ability: 'Lightning Rod' } },
});

// In-cut Reg M-D bench pool (every species, ability, and Mega Stone is strictly
// above the 1% cut in 2026-12-07, and Mega Stones never collide with held items).
const incutMon = (species, ability, held, moveList, evs = {}, nature = 'Hardy') => ({
  name: species, species, ability, item: held, moves: moveList, evs, nature,
  gender: ['Metagross', 'Gholdengo'].includes(species) ? 'N' : 'M', level: 50,
});
const incutBench = [
  incutMon('Gengar', 'Cursed Body', 'Gengarite', ['Protect'], { spe: 32 }, 'Timid'),
  incutMon('Metagross', 'Clear Body', 'Metagrossite', ['Protect'], { atk: 32 }, 'Adamant'),
  incutMon('Charizard', 'Solar Power', 'Charizardite Y', ['Protect'], { spa: 32 }, 'Timid'),
  incutMon('Baxcalibur', 'Thermal Exchange', 'Baxcalibrite', ['Protect'], { atk: 32 }, 'Adamant'),
  incutMon('Tyranitar', 'Sand Stream', 'Tyranitarite', ['Protect'], { atk: 32 }, 'Adamant'),
  incutMon('Slowbro', 'Regenerator', 'Slowbronite', ['Protect'], { hp: 32 }, 'Bold'),
];
const closedIncut = (id, leads, turns, extra = {}) => ({
  id,
  formatid: 'gen9championsvgc2026regmd',
  teams: leads.map(lead => [
    ...lead,
    ...incutBench.filter(b => !lead.some(a => a.species === b.species)).slice(0, 4),
  ]),
  turns,
  auditSlice: null,
  known: [true, false],
  channel: 1,
  drawLimit: 512,
  ...extra,
});

// Drought and both items are shown on p1. Timid Torkoal moves ahead of
// Slowbro and its Attack nature also matters to the damage display.
module.exports.closed = [
  auditFixture('closed-revealed-fields',
    [
      [item({ ...member('Torkoal', 'Drought', ['Facade'], { atk: 22, spe: 8 }), nature: 'Timid' }, 'Life Orb'),
        item({ ...member('Rotom-Wash', 'Levitate', ['Light Screen']), gender: 'N' }, 'Rocky Helmet')],
      [moves(arcanine, 'Extreme Speed'), slowbro],
    ],
    [turn(hit1, idle, hit2)], null,
    {
      shows: [
        /^\|-weather\|SunnyDay\|\[from\] ability: Drought\|/,
        /^\|-damage\|p2a:.*\|\[from\] item: Rocky Helmet\|\[of\] p1b:/,
        /^\|-damage\|p1a:.*\|\[from\] item: Life Orb$/,
      ],
    }),
  // All 12 slots are inside Reg M-D's 1% cut. Non-entry abilities, status moves,
  // opponent boosts, a contact hit below 50% HP, and end-of-turn upkeep refute
  // Intimidate, Drought, Air Balloon, Leftovers, Flame/Toxic Orb, Rocky Helmet,
  // Assault Vest, Mirror Herb, Sitrus Berry, and Life Orb.
  closedIncut('closed-incut-equipment-refutation',
    [
      [incutMon('Arcanine', 'Flash Fire', 'Wide Lens', ['Howl', 'Extreme Speed'], { hp: 0, atk: 24, def: 0, spe: 10 }, 'Adamant'),
        incutMon('Ninetales', 'Flash Fire', 'Shuca Berry', ['Calm Mind', 'Protect'], { hp: 16, def: 16, spd: 16 }, 'Timid')],
      [incutMon('Dragonite', 'Inner Focus', 'Yache Berry', ['Dragon Claw', 'Protect'], { hp: 16, atk: 32, spe: 18 }, 'Adamant'),
        incutMon('Gyarados', 'Moxie', 'Wacan Berry', ['Dragon Dance', 'Protect'], { hp: 16, def: 16, spd: 16 }, 'Impish')],
    ],
    [['move 1, move 1', 'move 1 1, move 1']],
    {
      shows: [
        /^\|-boost\|p1b: Ninetales\|spa\|1$/,
        /^\|-damage\|p1a: Arcanine\|/,
        /^\|-boost\|p2b: Gyarados\|atk\|1$/,
      ],
    }),
  // Both leads use two distinct moves (refuting Choice Band/Specs/Scarf) and deal
  // damage without recoil (refuting Life Orb), while their partners reveal
  // Leftovers and Sitrus Berry so Item Clause eliminates them from the leads.
  closedIncut('closed-incut-choice-and-life-orb',
    [
      [incutMon('Gholdengo', 'Good as Gold', 'Metal Coat', ['Nasty Plot', 'Hex'], { spa: 16, spe: 32 }, 'Modest'),
        incutMon('Archaludon', 'Sturdy', 'Leftovers', ['Iron Defense', 'Dragon Pulse'], { hp: 16, spa: 32, spe: 18 }, 'Modest')],
      [incutMon('Annihilape', 'Defiant', 'Spell Tag', ['Bulk Up', 'Facade'], { hp: 16, atk: 32, spe: 18 }, 'Adamant'),
        incutMon('Incineroar', 'Intimidate', 'Sitrus Berry', ['Bulk Up', 'Swords Dance'], { hp: 0, atk: 16, def: 16 }, 'Adamant')],
    ],
    [
      ['move 1, move 2 2', 'move 1, move 1'],
      ['move 2 2, move 1', 'move 2 2, move 1'],
    ],
    {
      shows: [
        /^\|-enditem\|p2b: Incineroar\|Sitrus Berry\|\[eat\]$/,
        /^\|-heal\|p1b: Archaludon\|.*\|\[from\] item: Leftovers$/,
        /^\|move\|p1a: Gholdengo\|Hex\|p2b: Incineroar$/,
        /^\|move\|p2a: Annihilape\|Facade\|p1b: Archaludon$/,
      ],
    }),
  // Miracle Seed Rillaboom and Mystic Water Primarina deal damage that separates
  // boosting items from inert items and partitions (item) <-> (nature, evs).
  closedIncut('closed-incut-correlated-equipment',
    [
      [incutMon('Rillaboom', 'Grassy Surge', 'Miracle Seed', ['Grassy Glide', 'Protect'], { hp: 16, atk: 32, spe: 18 }, 'Adamant'),
        incutMon('Clefable', 'Unaware', 'Babiri Berry', ['Amnesia', 'Protect'], { hp: 32, def: 16, spd: 18 }, 'Calm')],
      [incutMon('Primarina', 'Liquid Voice', 'Mystic Water', ['Chilling Water', 'Protect'], { hp: 16, spa: 32, spe: 18 }, 'Modest'),
        incutMon('Snorlax', 'Thick Fat', 'Chople Berry', ['Amnesia', 'Protect'], { hp: 32, def: 16, spd: 18 }, 'Impish')],
    ],
    [['move 1 2, move 1', 'move 1 2, move 1']],
    {
      shows: [
        /^\|-fieldstart\|move: Grassy Terrain\|\[from\] ability: Grassy Surge\|/,
        /^\|move\|p1a: Rillaboom\|Grassy Glide\|p2b: Snorlax$/,
        /^\|move\|p2a: Primarina\|Chilling Water\|p1b: Clefable$/,
      ],
    }),
  // Both Sitrus Berry Farigiraf land at exactly 101/201 (50/100g), one HP above
  // the Sitrus trigger. Neither eats its berry; Sitrus Berry must remain kept.
  closedIncut('closed-incut-sitrus-boundary',
    [
      [incutMon('Farigiraf', 'Armor Tail', 'Sitrus Berry', ['Nasty Plot', 'Protect'], { hp: 6, spe: 2 }, 'Hardy'),
        incutMon('Eelektross', 'Levitate', 'Eelektrossite', ['Super Fang', 'Protect'], { hp: 16, spe: 4 }, 'Modest')],
      [incutMon('Farigiraf', 'Armor Tail', 'Sitrus Berry', ['Nasty Plot', 'Protect'], { hp: 6, spe: 0 }, 'Hardy'),
        incutMon('Eelektross', 'Levitate', 'Eelektrossite', ['Super Fang', 'Protect'], { hp: 16, spe: 0 }, 'Modest')],
    ],
    [['move 1, move 1 1', 'move 1, move 1 1']],
    {
      shows: [
        /^\|-damage\|p[12]a: Farigiraf\|50\/100g$/,
        /^\|-damage\|p[12]a: Farigiraf\|101\/201$/,
      ],
    }),
  // Both Incineroar endure Close Combat into Figy Berry confusion, proving a
  // -Atk nature and eliminating 17 of the 21 nature classes in both closed views.
  closedIncut('closed-incut-figy-nature',
    [
      [incutMon('Incineroar', 'Intimidate', 'Figy Berry', ['Endure', 'Protect'], { hp: 16, def: 16, spd: 16, spe: 2 }, 'Modest'),
        incutMon('Annihilape', 'Defiant', 'Life Orb', ['Close Combat', 'Protect'], { atk: 32, spe: 32 }, 'Adamant')],
      [incutMon('Incineroar', 'Intimidate', 'Figy Berry', ['Endure', 'Protect'], { hp: 16, def: 16, spd: 16, spe: 0 }, 'Bold'),
        incutMon('Annihilape', 'Defiant', 'Life Orb', ['Close Combat', 'Protect'], { atk: 32, spe: 28 }, 'Adamant')],
    ],
    [['move 1, move 1 1', 'move 1, move 1 1']],
    {
      formatid: 'gen9championsvgc2026regmd@@@+Figy Berry',
      shows: [
        /^\|-enditem\|p1a: Incineroar\|Figy Berry\|\[eat\]$/,
        /^\|-start\|p1a: Incineroar\|confusion$/,
        /^\|-enditem\|p2a: Incineroar\|Figy Berry\|\[eat\]$/,
        /^\|-start\|p2a: Incineroar\|confusion$/,
      ],
    }),
];

module.exports.audit = [
  {
    id: 'solo-copied-stat-write',
    formatid: 'gen9championsvgc2026regmd',
    known: [true, false],
    channel: 1,
    teams: [
      [withEvs(samurott, { spe: 32 }), arcanineSupport, ...teams[0].slice(2)],
      [
        member('Medicham', 'Pure Power', ['Power Trick', 'Baton Pass']),
        moves(teams[1][3], 'Nasty Plot'),
        withEvs(moves(torkoal, 'Facade'), { def: 32 }),
        slowbro, teams[1][2], teams[1][4],
      ],
    ],
    turns: [turn(idle), turn(idle, idle, 'move 2'), [null, 'switch 3, pass'], turn(idle, idle, hit1)],
    auditSlice: { 'p2:2': { atk: [0, 16, 32], def: null } },
    excludedSpreads: [{ 'p2:2': {} }],
    shows: [/^\|-start\|p2a: Medicham\|Power Trick$/, /^\|switch\|p2a: Torkoal\|/, /^\|move\|p2a: Torkoal\|Facade\|p1a:/],
  },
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
  // The next turn's special hit must start at the exact HP left by another
  // attacker's physical hit. Neither turn restores the target to full.
  both('spectator-double-target',
    [withEvs(moves(dragonite, 'Dragon Claw', 'Roost'), { atk: 25, spe: 16 }),
      withEvs(moves(goodra, 'Dragon Pulse', 'Protect'), { spa: 24, spe: 8 })],
    [withEvs(samurott, { hp: 16, def: 16, spd: 16 }), slowbro],
    [turn(hit1, 'move 2'), turn('move 2', hit1)],
    { 'p1:0': { atk: [0, 24, 25, 32] }, 'p1:1': { spa: [0, 23, 24, 32] }, 'p2:0': { hp: [0, 15, 16, 32] } },
    { drawLimit: 2048, shows: [/^\|move\|p1a:.*\|Dragon Claw\|p2a:/, /^\|move\|p1b:.*\|Dragon Pulse\|p2a:/, /^\|-damage\|p2a:/] }),
  // Speed on either side can change the power. The attacker's Attack and
  // Speed must be supported by the same defender Speed and damage roll.
  both('spectator-gyro-ball-pair-rows',
    [withEvs(moves(torkoal, 'Gyro Ball'), { atk: 24, spe: 2 }), roost],
    [withEvs(falinks, { hp: 16, def: 16, spe: 18 }), slowbro], [turn()],
    { 'p1:0': { atk: [21, 24, 27, 30], spe: [0, 2, 4, 6, 8] }, 'p2:0': { spe: [14, 18, 22] } },
    { drawLimit: 2048, shows: [/^\|move\|p1a:.*\|Gyro Ball\|p2a:/, /^\|-damage\|p2a:/] }),
  // Goodra acts between 99-Speed Falinks and 102-Speed Samurott in both
  // orders. It has to pay for that Speed alongside both attacking stats.
  both('spectator-trick-room-flip',
    [withEvs(goodra, { atk: 25, spa: 21, spe: 20 }), moves(slowbro, 'Trick Room', 'Iron Defense')],
    [withEvs(falinks, { def: 14, spd: 16, spe: 4 }), withEvs(samurott, { spe: 12 })],
    [turn(), turn(secondHit, 'move 2')],
    { 'p1:0': { atk: [21, 25], spa: [18, 21], spe: [16, 18, 20, 21, 24, 26] }, 'p2:0': { spe: [2, 4, 8] } },
    { drawLimit: 2048, shows: [/^\|-fieldstart\|move: Trick Room\|/, /^\|move\|p1a:.*\|Facade\|p2a:/, /^\|move\|p1a:.*\|Dragon Pulse\|p2a:/] }),
  // Night Shade fixes the holder's missing HP before Facade. The Bell
  // heal and the target's damage display must use the same damage amount.
  both('spectator-shell-bell',
    [item(withEvs(moves(goodra, 'Facade'), { hp: 16, atk: 24, spe: 2 }), 'Shell Bell'), roost],
    [withEvs(falinks, { hp: 16, def: 16 }), nightShade], [turn(hit1, idle, idle, hit1)],
    { 'p1:0': { hp: [14, 15, 16, 17], atk: [21, 24, 27, 30] }, 'p2:0': { hp: [12, 16, 20, 24] } },
    { drawLimit: 4096, shows: [/^\|-damage\|p1a:/, /^\|-damage\|p2a:/, /^\|-heal\|p1a:.*\|\[from\] item: Shell Bell(?:\||$)/] }),
  // Leftovers advances the source's HP between two drains, including on
  // the turn without a hit. Neither Pokémon starts the second drain at full.
  both('spectator-nonconsecutive-drain-leftovers',
    [item(member('Venusaur', 'Overgrow', ['Giga Drain', 'Sunny Day'], { hp: 16, spa: 24 }), 'Leftovers'), slowbro],
    [withEvs(torkoal, { hp: 16, spd: 16 }), shadeSetup],
    [turn(hit1, idle, idle, hit1), turn('move 2', idle, idle, 'move 2'), turn(hit1, idle, idle, 'move 2')],
    { 'p1:0': { hp: [12, 14, 16, 18], spa: [20, 22, 24, 26] }, 'p2:0': { spd: [12, 14, 16, 18] } },
    { drawLimit: 4096, shows: [/^\|-heal\|p1a:.*\|\[from\] drain/, /^\|-heal\|p1a:.*\|\[from\] item: Leftovers$/, /^\|move\|p1a:.*\|Sunny Day\|/] }),
  // Fixed damage brackets the split. Both resulting buckets must contain
  // the same post-split HP, with neither participant capped at max HP.
  both('spectator-pain-split',
    [{ ...member('Rotom-Wash', 'Levitate', ['Light Screen', 'Pain Split'], { hp: 16, spe: 25 }), gender: 'N' }, nightShade],
    [withEvs(torkoal, { hp: 16 }), slowbro], [turn(idle, hit1), turn(secondHit, hit1)],
    { 'p1:0': { hp: [8, 12, 14, 15, 16, 17, 18, 20] }, 'p2:0': { hp: [8, 12, 14, 15, 16, 17, 18, 20] } },
    { drawLimit: 2048, shows: [/^\|-sethp\|p1a:.*\|\[from\] move: Pain Split/, /^\|-sethp\|p2a:.*\|\[from\] move: Pain Split/, /^\|-damage\|p2a:/] }),
  // The second hit must start from the first hit's actual HP bucket
  // witness. Shell Armor keeps both damage rolls free of critical hits.
  both('spectator-twin-beam',
    [member('Farigiraf', 'Armor Tail', ['Twin Beam'], { spa: 24, spe: 14 }), roost],
    [samurott, slowbro], [turn()],
    { 'p1:0': { spa: [18, 22, 24, 26] }, 'p2:0': { hp: [12, 14, 16, 19], spd: [12, 14, 16, 20] } },
    { drawLimit: 4096, shows: [/^\|move\|p1a:.*\|Twin Beam\|p2a:/, /^\|-hitcount\|p2a:.*\|2$/] }),
  // Defense serves as bulk and attack on the Falinks arm. Dragon Pulse
  // sets Eruption's power on the Torkoal arm. Eruption must also start
  // from the exact Goodra HP that Brick Break left on the other arm.
  both('spectator-two-stat-coupled-star',
    [withEvs(moves(goodra, 'Body Press', 'Dragon Pulse'), { hp: 12, def: 16, spa: 18, spd: 3, spe: 17 }),
      moves(roost, 'Roost', 'Protect')],
    [withEvs(moves(falinks, 'Brick Break', 'Sunny Day'), { atk: 2, def: 12, spe: 4 }),
      withEvs(moves(torkoal, 'Iron Defense', 'Eruption'), { hp: 16, spa: 2, spd: 16 })],
    [turn(hit1, idle, hit1), turn('move 2 2', 'move 2', 'move 2', 'move 2')],
    {
      'p1:0': { hp: [12, 32], def: [0, 16, 32], spa: [0, 18], spd: [0, 3] },
      'p2:0': { atk: [2, 16] }, 'p2:1': { spa: [2, 16] },
    },
    {
      drawLimit: 4096,
      shows: [
        /^\|move\|p2a:.*\|Brick Break\|p1a:/, /^\|move\|p1a:.*\|Body Press\|p2a:/,
        /^\|move\|p1a:.*\|Dragon Pulse\|p2b:/, /^\|move\|p2b:.*\|Eruption\|/,
        /^\|-activate\|p1b:.*\|move: Protect$/,
      ],
    }),
  // The first hit must put Samurott at or below half HP. The same max HP
  // determines the Berry heal and the HP the second hit starts from.
  both('spectator-sitrus-berry',
    [member('Venusaur', 'Overgrow', ['Seed Bomb'], { atk: 24 }), torkoal],
    [item(withEvs(samurott, { hp: 16, def: 16 }), 'Sitrus Berry'), slowbro], repeated,
    { 'p1:0': { atk: [0, 20, 24, 32] }, 'p2:0': { hp: [0, 16, 32], def: [0, 15, 16, 17, 32] } },
    {
      drawLimit: 4096,
      shows: [
        /^\|move\|p1a:.*\|Seed Bomb\|p2a:/, /^\|-enditem\|p2a:.*\|Sitrus Berry\|\[eat\]$/,
        /^\|-heal\|p2a:.*\|\[from\] item: Sitrus Berry(?:\||$)/,
      ],
    }),
  // Both items take a different fraction of the same attacker max HP.
  // The second contact hit continues both Pokémon's HP histories.
  both('spectator-life-orb-rocky-helmet',
    [item(withEvs(moves(dragonite, 'Dragon Claw'), { hp: 16, atk: 24 }), 'Life Orb'), roost],
    [item(withEvs(moves(torkoal, 'Amnesia'), { hp: 16, def: 16 }), 'Rocky Helmet'), slowbro], repeated,
    {
      'p1:0': { hp: [0, 16, 32], atk: [0, 24, 32] },
      'p2:0': { hp: [0, 16, 32], def: [0, 16] },
    },
    {
      drawLimit: 4096,
      shows: [
        /^\|move\|p1a:.*\|Dragon Claw\|p2a:/, /^\|-damage\|p2a:/,
        /^\|-damage\|p1a:.*\|\[from\] item: Rocky Helmet\|\[of\] p2a:/,
        /^\|-damage\|p1a:.*\|\[from\] item: Life Orb$/,
      ],
    }),
  // A pure 4-Pokémon cycle with zero triangles: Gardevoir >= Falinks,
  // Decidueye >= Gardevoir, Goodra-Hisui >= Decidueye, and Goodra-Hisui hits
  // Falinks with Facade and Dragon Pulse across a full-HP Heal Pulse. Pair,
  // star, and triangle projections miss the 3-hop Speed chain to Falinks;
  // global team consistency proves the fast bulky Falinks impossible.
  both('spectator-four-mon-cycle',
    [{ ...withEvs(moves(guardedGoodra, 'Facade', 'Dragon Pulse', 'Dragon Tail'), { atk: 23, spa: 22, spe: 21 }), nature: 'Hasty' },
      member('Decidueye', 'Overgrow', ['Swords Dance', 'Nasty Plot', 'Protect', 'Helping Hand'], { spe: 20 })],
    [withEvs(moves(falinks, 'Swords Dance', 'Helping Hand'), { spe: 12 }),
      member('Gardevoir', 'Synchronize', ['Heal Pulse', 'Calm Mind', 'Vacuum Wave'], { spe: 9 })],
    [
      ['move 3 2, move 4 -1', 'move 1, move 2'],
      ['move 1 1, move 1', 'move 2 -2, move 3 2'],
      ['move 3 2, move 2', 'move 2 -2, move 1 -1'],
      ['move 2 1, move 3', 'move 2 -2, move 3 2'],
    ],
    {
      'p1:0': { atk: [14, 23, 32], spa: [14, 22], spe: [21, 32] },
      'p2:0': { def: [0, 16, 20], spe: [12, 22, 26] },
    },
    {
      seed: '1,2,3,5',
      drawLimit: 2048,
      excludedSpreads: [{ 'p2:0': { hp: 0, def: 20, spd: 0, spe: 22 } }],
      partnerSlices: {
        'p2:0': {
          'p1:0': { atk: [0, 23, 32], spa: [0, 22, 32], spe: [21, 29, 32] },
          'p1:1': { spe: [20, 29] },
          'p2:1': { spe: [9, 18] },
        },
      },
      shows: [
        /^\|move\|p1a: Goodra\|Facade\|p2a: Falinks$/,
        /^\|-heal\|p2a: Falinks\|100\/100$/,
        /^\|move\|p1a: Goodra\|Dragon Pulse\|p2a: Falinks$/,
      ],
    }),
  // Baton Pass brings Porygon-Z in after Gardevoir's (Def, SpD) is narrowed.
  // Download boosts SpA, proving Arcanine's Def - SpD outweighs Gardevoir's.
  {
    id: 'solo-download-def-spd',
    formatid: 'gen9championsvgc2026regmd',
    known: [true, false],
    channel: 1,
    teams: [
      [
        member('Gengar', 'Cursed Body', ['Night Shade', 'Clear Smog', 'Protect'], { spa: 0, spe: 32 }),
        member('Scizor', 'Swarm', ['Aerial Ace', 'Baton Pass'], { atk: 0, spe: 0 }),
        member('Porygon-Z', 'Download', ['Protect']),
        teams[0][1], teams[0][2], teams[0][3],
      ],
      [
        member('Arcanine', 'Justified', ['Sunny Day'], { def: 32, spd: 0 }),
        member('Gardevoir', 'Synchronize', ['Sunny Day'], { hp: 32, def: 32, spd: 0 }),
        slowbro, teams[1][2], teams[1][3], teams[1][5],
      ],
    ],
    turns: [
      ['move 1 2, move 1 2', 'move 1, move 1'],
      ['move 2 2, move 2', 'move 1, move 1'],
      ['pass, switch 3', null],
    ],
    auditSlice: { 'p2:0': { def: [0, 8, 16, 24, 32], spd: [0, 8, 16, 24, 32] } },
    excludedSpreads: [{ 'p2:0': { def: 0, spd: 32 } }],
    drawLimit: 8192,
    shows: [
      /^\|switch\|p1b: Porygon-Z\|/,
      /^\|-ability\|p1b: Porygon-Z\|Download\|boost$/,
      /^\|-boost\|p1b: Porygon-Z\|spa\|1$/,
    ],
  },
  // Snorlax takes a hit and uses Rest to return to full HP; Grassy Terrain does
  // not heal it at upkeep. Verifies full-HP residual heal gate soundness.
  solo('solo-grassy-full-hp',
    member('Rillaboom', 'Grassy Surge', ['Grassy Glide', 'Protect']),
    member('Snorlax', 'Thick Fat', ['Rest', 'Sunny Day'], { hp: 16, def: 16 }),
    [turn()], bulk,
    {
      shows: [
        /^\|-fieldstart\|move: Grassy Terrain\|\[from\] ability: Grassy Surge\|/,
        /^\|-heal\|p2a: Snorlax\|100\/100 slp\|\[silent\]$/,
      ],
    }),
  // Azumarill takes Night Shade above half HP and succeeds with Belly Drum.
  solo('solo-belly-drum-threshold',
    withEvs(nightShade, { spe: 32 }),
    member('Azumarill', 'Thick Fat', ['Belly Drum', 'Protect'], { hp: 16 }),
    [turn()], { hp: null, def: [0, 16, 32] },
    {
      shows: [/^\|-setboost\|p2a: Azumarill\|atk\|6\|\[from\] move: Belly Drum$/],
    }),
  // Kommo-o (hp: 0, maxhp 150) takes two fixed 50-damage hits down to 50/150
  // (33/100), strictly above floor(150 * 33 / 100) = 49, and succeeds with
  // Clangorous Soul down to 1/150 (1/100).
  auditFixture('solo-clangorous-soul-threshold',
    [
      [withEvs(moves(nightShade, 'Night Shade', 'Protect'), { spe: 32 }),
        member('Annihilape', 'Vital Spirit', ['Seismic Toss', 'Protect'], { spe: 32 })],
      [member('Kommo-o', 'Overcoat', ['Clangorous Soul', 'Protect'], { hp: 0 }), moves(slowbro, 'Protect')],
    ],
    [['move 1 1, move 1 1', 'move 1, move 1']],
    { 'p2:0': { hp: null, def: [0, 16, 32] } },
    {
      shows: [
        /^\|-damage\|p2a: Kommo-o\|33\/100$/,
        /^\|move\|p2a: Kommo-o\|Clangorous Soul\|p2a: Kommo-o$/,
        /^\|-damage\|p2a: Kommo-o\|1\/100$/,
      ],
    }),
  // Twin Beam drops Drampa across half HP over two hits, triggering Berserk.
  solo('solo-multihit-berserk',
    item({ ...member('Farigiraf', 'Armor Tail', ['Twin Beam', 'Protect'], { spa: 32, spe: 32 }), nature: 'Modest' }, 'Life Orb'),
    member('Drampa', 'Berserk', ['Sunny Day'], { hp: 16, spd: 0 }),
    [turn()], specialBulk,
    {
      shows: [
        /^\|-hitcount\|p2a: Drampa\|2$/,
        /^\|-ability\|p2a: Drampa\|Berserk\|boost$/,
        /^\|-boost\|p2a: Drampa\|spa\|1$/,
      ],
    }),
  // Multi-hit Scale Shot + Shell Bell in spectator view couples the sum of hit
  // damages to Samurott's actual HP drop via sameVictim.
  both('spectator-multihit-shell-bell',
    [item(withEvs(moves(dragonite, 'Scale Shot'), { hp: 16, atk: 24, spe: 2 }), 'Shell Bell'),
      withEvs(nightShade, { spe: 32 })],
    [withEvs(samurott, { hp: 16, def: 16 }), moves(slowbro, 'Protect')],
    [['move 1 1, move 1 -1', 'move 1, move 1']],
    { 'p1:0': { hp: [12, 16, 20], atk: [20, 24, 28] }, 'p2:0': { hp: [16, 24, 32], def: [0, 12, 16] } },
    {
      seed: '1,2,3,5',
      drawLimit: 4096,
      excludedSpreads: [{ 'p2:0': { hp: 32, def: 12 } }],
      partnerSlices: { 'p2:0': { 'p1:0': { hp: [12, 16, 20], atk: [20, 24, 28] } } },
      shows: [
        /^\|-hitcount\|p2a: Samurott\|5$/,
        /^\|-heal\|p1a: Dragonite\|.*\|\[from\] item: Shell Bell\|\[of\] p2a: Samurott$/,
      ],
    }),
];

// Real Reg M-D games played again as mimic battles (their open sheets, usage spreads, real
// choices) and cut to the turns their logs prove: the closed oracle's measure of what real
// teams leave. Each one showed false positives when it was added. Only the closed oracle reads
// them; player names are the defaults.
module.exports.closedCorpus = [
  // Real Reg M-D game 1 (2026-12-13), cut to its first two proved turns. From p2's screen, p1's Heatran keeps range corners its shown damage refutes under an unresolved nature (223 FP at 9ff0301).
  {
    id: "closed-corpus-heatran-damage",
    formatid: "gen9championsvgc2026regmd",
    usageFormat: "gen9championsvgc2026regmdbo3",
    seed: "13008,33646,63089,47799",
    source: "mimic:gen9championsvgc2026regmdbo3-2728112555",
    preview: ["team 614235", "team 534126"],
    teams: [
      [
        {"name": "Rillaboom", "species": "Rillaboom", "item": "Assault Vest", "ability": "Grassy Surge", "moves": ["Grassy Glide", "Wood Hammer", "High Horsepower", "Fake Out"], "nature": "Jolly", "evs": {"hp": 2, "atk": 32, "def": 0, "spa": 0, "spd": 0, "spe": 32}, "gender": "M", "level": 50},
        {"name": "Garchomp", "species": "Garchomp", "item": "Garchompite Z", "ability": "Rough Skin", "moves": ["Draco Meteor", "Protect", "Earth Power", "Flamethrower"], "nature": "Timid", "evs": {"hp": 2, "atk": 0, "def": 0, "spa": 32, "spd": 0, "spe": 32}, "gender": "F", "level": 50},
        {"name": "Latios", "species": "Latios", "item": "Choice Specs", "ability": "Levitate", "moves": ["Flip Turn", "Draco Meteor", "Luster Purge", "Tailwind"], "nature": "Timid", "evs": {"hp": 1, "atk": 11, "def": 22, "spa": 10, "spd": 10, "spe": 12}, "gender": "M", "level": 50},
        {"name": "Heatran", "species": "Heatran", "item": "Heatranite", "ability": "Flash Fire", "moves": ["Heat Wave", "Earth Power", "Flash Cannon", "Protect"], "nature": "Modest", "evs": {"hp": 1, "atk": 4, "def": 31, "spa": 10, "spd": 19, "spe": 1}, "gender": "F", "level": 50},
        {"name": "Ninetales", "species": "Ninetales-Alola", "item": "Light Clay", "ability": "Snow Warning", "moves": ["Aurora Veil", "Blizzard", "Moonblast", "Encore"], "nature": "Timid", "evs": {"hp": 3, "atk": 0, "def": 1, "spa": 32, "spd": 1, "spe": 29}, "gender": "M", "level": 50},
        {"name": "Sneasler", "species": "Sneasler", "item": "Grassy Seed", "ability": "Unburden", "moves": ["Dire Claw", "Close Combat", "Protect", "Rock Slide"], "nature": "Adamant", "evs": {"hp": 20, "atk": 5, "def": 0, "spa": 15, "spd": 3, "spe": 23}, "gender": "F", "level": 50},
      ],
      [
        {"name": "Regieleki", "species": "Regieleki", "item": "Choice Specs", "ability": "Transistor", "moves": ["Thunder Cage", "Volt Switch", "Rising Voltage", "Electroweb"], "nature": "Modest", "evs": {"hp": 9, "atk": 21, "def": 7, "spa": 0, "spd": 7, "spe": 22}, "gender": "N", "level": 50},
        {"name": "Raichu", "species": "Raichu", "item": "Raichunite X", "ability": "Lightning Rod", "moves": ["Fake Out", "Protect", "Helping Hand", "Drain Punch"], "nature": "Jolly", "evs": {"hp": 2, "atk": 32, "def": 0, "spa": 0, "spd": 0, "spe": 32}, "gender": "F", "level": 50},
        {"name": "Farigiraf", "species": "Farigiraf", "item": "Sitrus Berry", "ability": "Armor Tail", "moves": ["Psychic", "Helping Hand", "Trick Room", "Protect"], "nature": "Bold", "evs": {"hp": 29, "atk": 0, "def": 20, "spa": 0, "spd": 17, "spe": 0}, "gender": "F", "level": 50},
        {"name": "Abomasnow", "species": "Abomasnow", "item": "Abomasite", "ability": "Snow Warning", "moves": ["Protect", "Blizzard", "Energy Ball", "Ice Shard"], "nature": "Quiet", "evs": {"hp": 32, "atk": 0, "def": 2, "spa": 32, "spd": 0, "spe": 0}, "gender": "F", "level": 50},
        {"name": "Heatran", "species": "Heatran", "item": "Shuca Berry", "ability": "Flash Fire", "moves": ["Protect", "Heat Wave", "Flash Cannon", "Earth Power"], "nature": "Modest", "evs": {"hp": 21, "atk": 16, "def": 11, "spa": 15, "spd": 0, "spe": 3}, "gender": "F", "level": 50},
        {"name": "Primarina", "species": "Primarina", "item": "Leftovers", "ability": "Liquid Voice", "moves": ["Calm Mind", "Protect", "Hyper Voice", "Moonblast"], "nature": "Bold", "evs": {"hp": 10, "atk": 9, "def": 6, "spa": 16, "spd": 0, "spe": 25}, "gender": "F", "level": 50},
      ],
    ],
    turns: [
      ["move 3, move 2 2", "move 1, move 3"],
      ["switch 3, move 3 1", "move 4 2, move 1 1"],
    ],
    turnCount: 2,
    drawLimit: 2048,
  },
  // Real Reg M-D game 1 (2026-12-13), first turn. From p2's screen, p1's Hydreigon keeps damage corners its hit on p2's Indeedee refutes (201 FP), and Armarouge keeps Psychic Seed, which the Psychic Terrain on the field would have consumed.
  {
    id: "closed-corpus-psychic-seed",
    formatid: "gen9championsvgc2026regmd",
    usageFormat: "gen9championsvgc2026regmdbo3",
    seed: "5396,36078,20438,17478",
    source: "mimic:gen9championsvgc2026regmdbo3-2728138398",
    preview: ["team 412635", "team 243516"],
    teams: [
      [
        {"name": "Primarina", "species": "Primarina", "item": "Eject Button", "ability": "Liquid Voice", "moves": ["Aqua Jet", "Hyper Voice", "Moonblast", "Protect"], "nature": "Modest", "evs": {"hp": 28, "atk": 0, "def": 1, "spa": 14, "spd": 0, "spe": 23}, "gender": "F", "level": 50},
        {"name": "Armarouge", "species": "Armarouge", "item": "Weakness Policy", "ability": "Weak Armor", "moves": ["Psychic", "Armor Cannon", "Aura Sphere", "Protect"], "nature": "Modest", "evs": {"hp": 0, "atk": 0, "def": 0, "spa": 32, "spd": 2, "spe": 32}, "gender": "M", "level": 50},
        {"name": "Indeedee", "species": "Indeedee-F", "item": "Rocky Helmet", "ability": "Psychic Surge", "moves": ["Helping Hand", "Follow Me", "Psychic", "Trick Room"], "nature": "Bold", "evs": {"hp": 32, "atk": 0, "def": 32, "spa": 0, "spd": 2, "spe": 0}, "gender": "F", "level": 50},
        {"name": "Hydreigon", "species": "Hydreigon", "item": "Sitrus Berry", "ability": "Levitate", "moves": ["Dark Pulse", "Tailwind", "Draco Meteor", "Flamethrower"], "nature": "Calm", "evs": {"hp": 9, "atk": 21, "def": 2, "spa": 5, "spd": 16, "spe": 13}, "gender": "M", "level": 50},
        {"name": "Gholdengo", "species": "Gholdengo", "item": "Life Orb", "ability": "Good as Gold", "moves": ["Nasty Plot", "Protect", "Make It Rain", "Shadow Ball"], "nature": "Modest", "evs": {"hp": 8, "atk": 16, "def": 8, "spa": 23, "spd": 2, "spe": 9}, "gender": "N", "level": 50},
        {"name": "Camerupt", "species": "Camerupt", "item": "Cameruptite", "ability": "Magma Armor", "moves": ["Earth Power", "Eruption", "Flamethrower", "Protect"], "nature": "Quiet", "evs": {"hp": 32, "atk": 0, "def": 0, "spa": 32, "spd": 2, "spe": 0}, "gender": "M", "level": 50},
      ],
      [
        {"name": "Metagross", "species": "Metagross", "item": "Metagrossite", "ability": "Clear Body", "moves": ["Psychic Fangs", "Bullet Punch", "Earthquake", "Protect"], "nature": "Adamant", "evs": {"hp": 2, "atk": 5, "def": 5, "spa": 28, "spd": 10, "spe": 16}, "gender": "N", "level": 50},
        {"name": "Indeedee", "species": "Indeedee-F", "item": "Psychic Seed", "ability": "Psychic Surge", "moves": ["Follow Me", "Heal Pulse", "Trick Room", "Psychic"], "nature": "Relaxed", "evs": {"hp": 32, "atk": 0, "def": 32, "spa": 0, "spd": 2, "spe": 0}, "gender": "F", "level": 50},
        {"name": "Camerupt", "species": "Camerupt", "item": "Cameruptite", "ability": "Solid Rock", "moves": ["Heat Wave", "Earth Power", "Ancient Power", "Protect"], "nature": "Quiet", "evs": {"hp": 32, "atk": 2, "def": 4, "spa": 11, "spd": 7, "spe": 10}, "gender": "M", "level": 50},
        {"name": "Glimmora", "species": "Glimmora", "item": "Focus Sash", "ability": "Toxic Debris", "moves": ["Sludge Bomb", "Power Gem", "Earth Power", "Spiky Shield"], "nature": "Modest", "evs": {"hp": 1, "atk": 0, "def": 0, "spa": 32, "spd": 1, "spe": 32}, "gender": "M", "level": 50},
        {"name": "Slowking", "species": "Slowking", "item": "Life Orb", "ability": "Regenerator", "moves": ["Expanding Force", "Scald", "Fire Blast", "Trick Room"], "nature": "Quiet", "evs": {"hp": 32, "atk": 0, "def": 2, "spa": 32, "spd": 0, "spe": 0}, "gender": "M", "level": 50},
        {"name": "Latios", "species": "Latios", "item": "Haban Berry", "ability": "Levitate", "moves": ["Tailwind", "Draco Meteor", "Luster Purge", "Protect"], "nature": "Timid", "evs": {"hp": 20, "atk": 2, "def": 4, "spa": 9, "spd": 5, "spe": 26}, "gender": "M", "level": 50},
      ],
    ],
    turns: [
      ["move 1 1, switch 3", "move 3, move 1 2"],
    ],
    turnCount: 1,
    drawLimit: 2048,
  },
  // mimic 2728325494 (2026-12-13), 2 turns. p2a flinches on turns 1 and 2, so the
  // oracle tries every selection its request offered (looseTurns). On main,
  // p2@p1/closed keeps 88 corner spreads of Sneasler (p2:5) that -damage refutes
  // under every selection.
  {
    id: "closed-corpus-flinch-damage",
    formatid: "gen9championsvgc2026regmd",
    usageFormat: "gen9championsvgc2026regmdbo3",
    seed: "9190,60944,54757,29373",
    source: "mimic:gen9championsvgc2026regmdbo3-2728325494",
    preview: ["team 135426", "team 163425"],
    teams: [
      [
        {"name": "Salamence", "species": "Salamence", "item": "Salamencite", "ability": "Intimidate", "moves": ["Protect", "Tailwind", "Draco Meteor", "Hyper Voice"], "nature": "Modest", "evs": {"hp": 2, "atk": 0, "def": 0, "spa": 32, "spd": 0, "spe": 32}, "gender": "M", "level": 50},
        {"name": "Incineroar", "species": "Incineroar", "item": "Sitrus Berry", "ability": "Intimidate", "moves": ["Fake Out", "Parting Shot", "Flare Blitz", "Taunt"], "nature": "Careful", "evs": {"hp": 28, "atk": 0, "def": 2, "spa": 0, "spd": 10, "spe": 26}, "gender": "M", "level": 50},
        {"name": "Rillaboom", "species": "Rillaboom", "item": "Life Orb", "ability": "Grassy Surge", "moves": ["Fake Out", "Grassy Glide", "Wood Hammer", "High Horsepower"], "nature": "Adamant", "evs": {"hp": 32, "atk": 15, "def": 0, "spa": 0, "spd": 19, "spe": 0}, "gender": "F", "level": 50},
        {"name": "Basculegion", "species": "Basculegion", "item": "Focus Sash", "ability": "Adaptability", "moves": ["Protect", "Aqua Jet", "Last Respects", "Liquidation"], "nature": "Adamant", "evs": {"hp": 4, "atk": 23, "def": 13, "spa": 0, "spd": 0, "spe": 26}, "gender": "M", "level": 50},
        {"name": "Sneasler", "species": "Sneasler", "item": "White Herb", "ability": "Unburden", "moves": ["Protect", "Fake Out", "Dire Claw", "Close Combat"], "nature": "Jolly", "evs": {"hp": 2, "atk": 32, "def": 0, "spa": 0, "spd": 0, "spe": 32}, "gender": "F", "level": 50},
        {"name": "Floette", "species": "Floette-Eternal", "item": "Floettite", "ability": "Flower Veil", "moves": ["Moonblast", "Draining Kiss", "Calm Mind", "Protect"], "nature": "Modest", "evs": {"hp": 14, "atk": 0, "def": 14, "spa": 19, "spd": 0, "spe": 19}, "gender": "F", "level": 50},
      ],
      [
        {"name": "Salamence", "species": "Salamence", "item": "Salamencite", "ability": "Intimidate", "moves": ["Hyper Voice", "Tailwind", "Protect", "Draco Meteor"], "nature": "Timid", "evs": {"hp": 7, "atk": 0, "def": 0, "spa": 26, "spd": 1, "spe": 32}, "gender": "F", "level": 50},
        {"name": "Rillaboom", "species": "Rillaboom", "item": "Assault Vest", "ability": "Grassy Surge", "moves": ["Fake Out", "Grassy Glide", "Wood Hammer", "High Horsepower"], "nature": "Adamant", "evs": {"hp": 32, "atk": 5, "def": 0, "spa": 0, "spd": 21, "spe": 8}, "gender": "M", "level": 50},
        {"name": "Kingambit", "species": "Kingambit", "item": "Chople Berry", "ability": "Defiant", "moves": ["Kowtow Cleave", "Low Kick", "Protect", "Sucker Punch"], "nature": "Adamant", "evs": {"hp": 0, "atk": 32, "def": 0, "spa": 0, "spd": 2, "spe": 32}, "gender": "F", "level": 50},
        {"name": "Basculegion", "species": "Basculegion", "item": "Sitrus Berry", "ability": "Adaptability", "moves": ["Last Respects", "Protect", "Aqua Jet", "Wave Crash"], "nature": "Adamant", "evs": {"hp": 21, "atk": 6, "def": 15, "spa": 0, "spd": 14, "spe": 10}, "gender": "M", "level": 50},
        {"name": "Heatran", "species": "Heatran", "item": "Leftovers", "ability": "Flash Fire", "moves": ["Heat Wave", "Flash Cannon", "Earth Power", "Protect"], "nature": "Modest", "evs": {"hp": 19, "atk": 7, "def": 0, "spa": 14, "spd": 22, "spe": 4}, "gender": "M", "level": 50},
        {"name": "Sneasler", "species": "Sneasler", "item": "Focus Sash", "ability": "Poison Touch", "moves": ["Poison Jab", "Protect", "Fake Out", "Close Combat"], "nature": "Jolly", "evs": {"hp": 2, "atk": 32, "def": 0, "spa": 0, "spd": 0, "spe": 32}, "gender": "M", "level": 50},
      ],
    ],
    turns: [
      ["switch 3, move 1 1", "move 4 1 mega, move 3 1"],
      ["move 2 1, move 4 2", "move 2, switch 3"],
    ],
    turnCount: 2,
    looseTurns: [1, 2],
    drawLimit: 2048,
  },
];
