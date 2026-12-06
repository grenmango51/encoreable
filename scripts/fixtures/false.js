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
