/** Teams and choices for the simulator-generated item-origin regressions. */
const formatid = 'gen9championsvgc2026regmd';
const mon = (species, ability, item = '', moves = ['Protect'], evs = { hp: 32, def: 32, spd: 2 }) =>
  ({ species, ability, item, moves, evs, nature: 'Serious', level: 50 });
const bench = [
  mon('Raichu', 'Static'), mon('Gengar', 'Cursed Body'),
  mon('Torkoal', 'Shell Armor'), mon('Garchomp', 'Rough Skin'),
];
const scizor = mon('Scizor', 'Technician', '', ['Swords Dance'], { hp: 32, atk: 32, def: 2 });
const pickup = {
  teams: [
    [mon('Dedenne', 'Pickup'), mon('Meowscarada', 'Overgrow', 'Wide Lens', ['Fling']), ...bench],
    [mon('Incineroar', 'Blaze', '', ['Bulk Up']), scizor, ...bench],
  ],
  choices: ['>p1 move 1, move 1 2', '>p2 move 1, move 1'],
};
const pickpocket = {
  teams: [
    [mon('Grimmsnarl', 'Pickpocket', '', ['Reflect', 'Light Screen'], { hp: 32, def: 32, spe: 2 }),
      mon('Pelipper', 'Keen Eye', '', ['Rain Dance'], { hp: 32, spa: 32, spe: 2 }), ...bench],
    [mon('Incineroar', 'Blaze', 'Air Balloon', ['Low Kick'], { hp: 32, atk: 32, spe: 2 }), scizor, ...bench],
  ],
  choices: ['>p1 move 1, move 1', '>p2 move 1 1, move 1', '>p1 move 2, move 1', '>p2 move 1 1, move 1'],
};
const illusionReturn = {
  teams: [
    [mon('Meowscarada', 'Overgrow', 'Wide Lens', ['Fling', 'Thief']),
      bench[0], scizor, mon('Zoroark', 'Illusion'), ...bench.slice(1, 3)],
    [mon('Snorlax', 'Immunity', 'Leftovers', ['Amnesia', 'Crunch']), scizor, ...bench],
  ],
  choices: [
    '>p1 move 1 2, move 1', '>p2 move 1, move 1',
    '>p1 switch 3, move 1', '>p2 move 1, move 1',
    '>p1 switch 3, move 1', '>p2 move 2 1, move 1',
    '>p1 move 2 1, move 1', '>p2 move 1, move 1',
  ],
};

module.exports = { formatid, pickup, pickpocket, illusionReturn };
