import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The leads reverse order between Terastallizing and moving. A
  // stronger attack must preserve that tie and the hit on its ally.
  const game = played('gen9doublesou', [
    [{ species: 'Walking Wake', ability: 'Protosynthesis', evs: { spa: 244, spe: 252 },
       nature: 'Timid', moves: ['Substitute'], teraType: 'Fairy' },
     { species: 'Iron Hands', ability: 'Quark Drive', moves: ['Swords Dance'] },
     { species: 'Torkoal', ability: 'Drought', moves: ['Curse'] }],
    [{ species: 'Raging Bolt', ability: 'Protosynthesis', evs: { hp: 252, spd: 252 }, nature: 'Calm', moves: ['Thunderclap'] },
     { species: 'Walking Wake', ability: 'Protosynthesis', evs: { spa: 252, spe: 252 },
       nature: 'Timid', item: 'Life Orb', moves: ['Tera Blast', 'Protect'], teraType: 'Fairy' },
     { species: 'Kingambit', ability: 'Defiant', moves: ['Swords Dance'] }],
  ], ['team 123', 'team 123'], [['move 1 terastallize, move 1', 'move 1 1, move 1 -1 terastallize'],
    ['move 1, switch 3', 'switch 3, move 2']], 0, '1,2,3,26');
  assert.match(game.observed.find(l => l.startsWith('|-terastallize|')), /p2b:/);
  assert.match(game.observed.find(l => l.startsWith('|move|') && l.includes('Walking Wake|')), /p1a:/);
  assert(game.observed.includes('|-start|p2b: Walking Wake|protosynthesisspa'));
  const [, theirs] = readOff(game);
  Object.assign(theirs[0], game.sets[1][0], { evs: { hp: 4, spa: 252, spe: 252 }, nature: '' });
  Object.assign(theirs[1], game.sets[1][1], { ivs: { spa: 0 }, evs: { hp: 3, spa: 80, spe: 252 }, nature: '' });
  theirs[2] = game.sets[1][2];
  const { built } = await searchReplay({ ...game, sets: [game.sets[0], theirs], known: [true, false], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
