import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Delphox', level: 29, nature: 'Quiet', ivs: { spe: 0 }, ability: 'Magician', moves: ['Dazzling Gleam'] },
      { species: 'Indeedee-F', level: 25, ability: 'Psychic Surge', moves: ['Calm Mind'] }],
    [{ species: 'Dragapult', level: 25, ability: 'Clear Body', nature: 'Brave', ivs: { spe: 0 }, item: 'Leftovers', moves: ['Dragon Dance'] },
      { species: 'Kingdra', level: 25, ability: 'Swift Swim', nature: 'Timid', item: 'Black Sludge', moves: ['Dragon Dance'], evs: { spe: 108 } }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0, '1,2,1,2');
  // No EV change alone lets their neutral natures tie.
  assert(game.observed.find(l => l.startsWith('|move|')).startsWith('|move|p2a: Dragapult|'));
  assert(game.observed.includes('|-item|p1a: Delphox|Black Sludge|[from] ability: Magician|[of] p2b: Kingdra'));
  for (const set of game.sets[1]) {
    delete set.nature;
    delete set.ivs;
    set.evs = { spe: 252 };
  }
  const { built } = await searchReplay({ ...game, known: [true, false], maxTrials: 8 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
