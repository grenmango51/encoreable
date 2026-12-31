import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // The earlier type change asks for another move at the front.
  // Hidden Power is no longer in the second slot when it hits.
  const game = played('gen9nationaldex', [
    [{ species: 'Porygon-Z', ability: 'Adaptability', item: 'Normalium Z',
      moves: ['Thunderbolt', 'Conversion', 'Hidden Power Fighting'], nature: 'Timid', evs: { spa: 252, spe: 252 } }],
    [{ species: 'Tyranitar', ability: 'Sand Stream', item: 'Tyranitarite', moves: ['Dragon Dance'], evs: { hp: 252 } }],
  ], ['team 1', 'team 1'], [['move 2 zmove', 'move 1'], ['move 3', 'move 1 mega']], 2, '1,2,3,7');
  const sets = [readOff(game)[0], game.sets[1]];
  sets[0][0].moves = ['Conversion', 'Hidden Power Bug'];
  const { built, sets: found } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify(built.report.diffs));
  assert.equal(found[0][0].moves[2], 'Hidden Power Fighting');
};
