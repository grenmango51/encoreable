import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The two leads reverse order between Terastallizing and moving.
  // An ability activation then asks for a different best stat on each.
  const game = played('gen9doublesou', [
    [{ species: 'Walking Wake', ability: 'Protosynthesis', evs: { spa: 244, spe: 252 },
       nature: 'Timid', moves: ['Substitute'], teraType: 'Fairy' },
     { species: 'Raging Bolt', ability: 'Protosynthesis', moves: ['Calm Mind'] },
     { species: 'Torkoal', ability: 'Drought', moves: ['Curse'] }],
    [{ species: 'Iron Hands', ability: 'Quark Drive', moves: ['Swords Dance'] },
     { species: 'Walking Wake', ability: 'Protosynthesis', evs: { spa: 252, spe: 252 },
       nature: 'Timid', moves: ['Substitute', 'Protect'], teraType: 'Fairy' }],
  ], ['team 123', 'team 12'], [['move 1 terastallize, move 1', 'move 1, move 1 terastallize'],
    ['move 1, switch 3', 'move 1, move 2']], 0, '1,2,3,8');
  assert.match(game.observed.find(l => l.startsWith('|-terastallize|')), /p2b:/);
  assert.match(game.observed.find(l => l.startsWith('|move|')), /p1a:/);
  assert(game.observed.includes('|-start|p2b: Walking Wake|protosynthesisspa'));
  const [, theirs] = readOff(game);
  theirs[0] = game.sets[1][0];
  Object.assign(theirs[1], game.sets[1][1], { ivs: { spa: 0 }, evs: { hp: 3, spa: 80, spe: 252 }, nature: '' });
  const { built } = await searchReplay({ ...game, sets: [game.sets[0], theirs], known: [true, false], maxTrials: 16 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
