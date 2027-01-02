// The first turn has no reason to ask about an attacking item. The next one uses it.
export const battles = [{
  formatid: 'gen9ou', teams: [
    [{ species: 'Dragonite', ability: 'Inner Focus', item: 'Dragon Fang', moves: ['Dragon Dance', 'Dragon Claw'], evs: { atk: 252 } }],
    [{ species: 'Dondozo', ability: 'Oblivious', moves: ['Waterfall'] }],
  ], lead: ['team 1', 'team 1'], choices: [['move 1', 'move 1'], ['move 2', 'move 1']],
  guess: ([[dragonite]]) => { dragonite.item = ''; }, maxTrials: 10,
}];
