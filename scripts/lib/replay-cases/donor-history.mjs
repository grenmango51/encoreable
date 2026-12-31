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
}];
