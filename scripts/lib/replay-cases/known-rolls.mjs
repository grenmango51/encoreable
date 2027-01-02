// Both teams are known, and some rolls of theirs print the whole battle. Only later lines tell
// which: the first roll that prints a hit right can leave a point too many for them.
const all = (seeds, battle) => seeds.map(seed => ({ channel: 0, known: true, most: 2, seed: `1,2,3,${seed}`, ...battle }));
const one = [1, 1].map(n => `team ${n}`);

export const battles = [
  // Both show 78% and 64% before the knockout, and the heal off it tells them apart: at another maximum too.
  ...[252, 232].flatMap(hp => all([9, 14], { formatid: 'gen9ou', teams: [
    [{ species: 'Iron Hands', ability: 'Quark Drive', moves: ['Fake Out', 'Drain Punch'] }],
    [{ species: 'Weavile', ability: 'Pressure', item: 'Choice Band', evs: { atk: 252, hp: 4 }, moves: ['Ice Spinner'] }],
  ], lead: one, choices: [['move 1', 'move 1'], ['move 2', 'move 1']], guess: sets => { sets[0][0].evs.hp = hp; } })),
  // What Psywave did to a Substitute shows only in the drain off what was left of it.
  ...all([3, 5, 9, 11, 12], { formatid: 'gen9nationaldex', teams: [
    [{ species: 'Suicune', ability: 'Pressure', moves: ['Substitute', 'Calm Mind'], evs: { hp: 252, spe: 252 }, nature: 'Timid' }],
    [{ species: 'Mew', ability: 'Synchronize', moves: ['Substitute', 'Psywave', 'Giga Drain'], evs: { spa: 252 }, nature: 'Modest' }],
  ], lead: one, choices: [['move 1', 'move 1'], ['move 2', 'move 2'], ['move 2', 'move 3']] }),
  // A Pain Split leaves both with half of what they had together, so it goes by the rolls of every hit before it.
  ...all([1, 14, 15], { formatid: 'gen9nationaldex', teams: [
    [{ species: 'Weezing', ability: 'Levitate', evs: { hp: 4, def: 252 }, moves: ['Pain Split', 'Will-O-Wisp', 'Smokescreen'] }],
    [{ species: 'Snorlax', ability: 'Thick Fat', evs: { hp: 100, atk: 4 }, moves: ['Body Slam'] }],
  ], lead: one, choices: [2, 3, 1, 3, 1, 3, 3].map(n => [`move ${n}`, 'move 1']) }),
  // Every hit of a war with Double-Edge says something of the HP of both.
  ...all([2, 4, 6], { formatid: 'gen3ou', teams: [
    [{ species: 'Skarmory', ability: 'Sturdy', item: 'Leftovers', evs: { hp: 252, def: 252 }, moves: ['Double-Edge'] }],
    [{ species: 'Steelix', ability: 'Sturdy', item: 'Leftovers', evs: { hp: 252, def: 100 }, moves: ['Double-Edge'] }],
  ], lead: ['move 1', 'move 1'], choices: Array(23).fill(['move 1', 'move 1']) }),
  // Two rolls print 94%, and one of them leaves less room for the heal than it gives. So can a drain fill it up.
  ...all([4, 5], { formatid: 'gen9ou', teams: [
    [{ species: 'Corviknight', gender: 'F', ability: 'Pressure', item: 'Leftovers', moves: ['Iron Defense'] }],
    [{ species: 'Azumarill', gender: 'F', ability: 'Thick Fat', moves: ['Aqua Jet'], evs: { atk: 4 } }],
  ], lead: one, choices: [['move 1', 'move 1']] }),
  ...[92, 96].flatMap(hp => all([4, 5], { formatid: 'gen9ou', teams: [
    [{ species: 'Mew', ability: 'Synchronize', nature: 'Bold', moves: ['Amnesia', 'Drain Punch'] }],
    [{ species: 'Blissey', gender: 'F', ability: 'Natural Cure', nature: 'Bold', evs: { hp, def: 252 }, moves: ['Seismic Toss', 'Calm Mind'] }],
  ], lead: one, choices: [['move 1', 'move 1'], ['move 2', 'move 2']] })),
  // Only two rolls together print the third line of six hits. The first that prints each leaves none for it.
  ...all([654], { formatid: 'gen9doublesubers', seed: '654,2,3,4', teams: [
    [{ species: 'Blissey', gender: 'F', ability: 'Natural Cure', moves: ['Calm Mind'] }, { species: 'Clefairy', gender: 'F', ability: 'Magic Guard', moves: ['Calm Mind'] }],
    [{ species: 'Archaludon', gender: 'M', ability: 'Stamina', item: 'Leftovers', nature: 'Bold', evs: { hp: 216, def: 140, spe: 128 }, moves: ['Iron Defense'] },
      { species: 'Whimsicott', gender: 'M', ability: 'Prankster', nature: 'Timid', evs: { hp: 4, spa: 252, spe: 252 }, moves: ['Beat Up'] },
      ...[['Kingambit', 'Defiant', 'M'], ['Landorus', 'Sheer Force', 'M'], ['Ogerpon', 'Defiant', 'F'], ['Tornadus', 'Prankster', 'M']].map(([species, ability, gender]) => ({ species, ability, gender, moves: ['Protect'] }))],
  ], lead: ['team 12', 'team 123456'], choices: [['move 1, move 1', 'move 1, move 1 -1']] }),
  // The recoil takes all that is left only after one of the two rolls that print 19%.
  ...all([45, 69], { formatid: 'gen3ou', teams: [
    [{ species: 'Slaking', gender: 'M', ability: 'Truant', moves: ['Return'], evs: { atk: 4 } }],
    [{ species: 'Zangoose', gender: 'M', ability: 'Immunity', moves: ['Double-Edge'], evs: { hp: 164, atk: 252 } }],
  ], lead: ['move 1', 'move 1'], choices: [] }),
  // A hit on a Substitute prints no HP. The drain off it, off what was left of it, or of a later one shows its roll.
  ...[[[2], 2], [[2], 6], [[2], 3], [[], 1], [[], 4], [[3, 3], 4]].flatMap(([prior, seed]) => all([seed], { formatid: 'gen9ou', teams: [
    [{ species: 'Zamazenta', ability: 'Dauntless Shield', moves: ['Substitute', 'Iron Defense'], evs: { hp: 148, spe: 252 } }],
    [{ species: 'Tropius', gender: 'F', ability: 'Harvest', moves: ['Substitute', 'Giga Drain', 'Body Slam'], evs: { hp: 172, spa: prior.length > 1 ? 100 : 0, spe: 4 } }],
  ], lead: one, choices: [['move 1', 'move 1'], ...prior.map(m => ['move 2', `move ${m}`]), ['move 2', 'move 2']] })),
  // So does the recoil, on the same turn or after one that broke it.
  ...[[2, 4, 1], [2, 4, 7], [5, 100, 5], [5, 100, 10]].flatMap(([turn, hp, seed]) => all([seed], { formatid: 'gen3ou', teams: [
    [{ species: 'Skarmory', gender: 'M', ability: 'Keen Eye', nature: 'Impish', moves: ['Substitute', 'Spikes'], evs: { hp: 252, def: 252 } }],
    [{ species: 'Slowbro', gender: 'F', ability: 'Own Tempo', nature: 'Adamant', moves: ['Double-Edge', 'Growl'], evs: { hp, atk: 252 } }],
  ], lead: ['move 1', 'move 2'], choices: Array(turn - 1).fill(['move 2', 'move 1']) })),
  // Whether it held and the recoil are the same roll. At the smaller maximum every roll with that recoil breaks it.
  ...[[252, 1], [252, 2], [252, 5], [64, 12]].flatMap(([hp, seed]) => all([seed], { formatid: 'gen3ou', teams: [
    [{ species: 'Umbreon', gender: 'M', ability: 'Synchronize', nature: 'Bold', moves: ['Substitute'], evs: { hp } }],
    [{ species: 'Slowbro', gender: 'F', ability: 'Own Tempo', nature: 'Adamant', moves: ['Double-Edge', 'Growl'], evs: { hp: 4, atk: 252 } }],
  ], lead: ['move 1', 'move 2'], choices: [['move 1', 'move 1']] })),
  // Weak hits, half of the HP left and heals, seen first under another spread.
  ...[[4, [1, 1, 2, 1, 1, 2, 1]], [7, [1, 2, 1, 1, 2, 1, 1]]].flatMap(([seed, moves]) => all([seed], { formatid: 'gen9ou', teams: [
    [{ species: 'Pachirisu', ability: 'Volt Absorb', evs: { atk: 252, spe: 252 }, moves: ['Quick Attack', 'Super Fang'] }],
    [{ species: 'Snorlax', ability: 'Thick Fat', item: 'Leftovers', evs: { hp: 252, def: 4 }, moves: ['Curse', 'Rest'] }],
  ], lead: one, choices: moves.map(n => [`move ${n}`, 'move 1']) })),
];
