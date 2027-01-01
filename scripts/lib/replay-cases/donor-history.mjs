// Glimmora feeds Meganium, then Frosmoth. Only what Frosmoth later pays to Abomasnow tells the
// maximum of the first from an item that raises what it gets.
export const battles = [{
  formatid: 'gen9ou', teams: [
    [{ species: 'Meganium', ability: 'Overgrow', moves: ['Substitute', 'Leech Seed'], item: 'Big Root', evs: { hp: 160, def: 4 } },
      { species: 'Frosmoth', ability: 'Ice Scales', moves: ['Quiver Dance'], evs: { def: 4 } }],
    [{ species: 'Glimmora', ability: 'Corrosion', moves: ['Stealth Rock'], evs: { def: 4 } },
      { species: 'Abomasnow', ability: 'Soundproof', moves: ['Substitute', 'Leech Seed'], evs: { hp: 252 } }],
  ], lead: ['team 12', 'team 12'], choices: [
    ['move 1', 'move 1'], ['move 2', 'move 1'], ['switch 2', 'move 1'],
    ['move 1', 'switch 2'], ['move 1', 'move 1'], ['move 1', 'move 2'],
  ], seed: '1,2,3,7',
  guess: ([[meganium, frosmoth], [glimmora]]) => {
    meganium.item = '';
    for (const [set, hp] of [[meganium, 0], [frosmoth, 128], [glimmora, 128]]) set.evs = { ...set.evs, hp };
  }, maxTrials: 30,
}, {
  // Two drains on one target. The last takes what the first left, so the item of the first drainer shows in what the other got.
  formatid: 'gen9doublesou', teams: [
    [{ species: 'Comfey', ability: 'Triage', moves: ['Substitute', 'Draining Kiss'], item: 'Big Root', nature: 'Careful', ivs: { spa: 0 }, evs: { hp: 252, def: 4 } },
      { species: 'Venusaur', ability: 'Overgrow', item: 'Miracle Seed', moves: ['Substitute', 'Giga Drain'], nature: 'Modest', evs: { spa: 252 } }],
    [{ species: 'Azumarill', ability: 'Huge Power', moves: ['Defense Curl'], evs: { hp: 4 } }, { species: 'Blissey', ability: 'Natural Cure', moves: ['Seismic Toss'] }],
  ], lead: ['team 12', 'team 12'], choices: ['move 1, move 1', 'move 1, move 1', 'move 2 1, move 2 1'].map(choice => [choice, 'move 1, move 1 2']), seed: '1,2,3,4',
  guess: ([[comfey], [azumarill]]) => {
    comfey.item = '';
    for (const [set, hp] of [[comfey, 0], [azumarill, 16]]) set.evs = { ...set.evs, hp };
  }, maxTrials: 12,
}];
