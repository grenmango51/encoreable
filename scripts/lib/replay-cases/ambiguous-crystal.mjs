import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const play = throughBench => played('gen9nationaldex', [
    [{ species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Nasty Plot'] },
      ...(throughBench ? [{ species: 'Mew', ability: 'Synchronize', moves: ['Nasty Plot'] }] : []),
      { species: 'Lucario', ability: 'Inner Focus', item: 'Fightinium Z', moves: ['Close Combat'] }],
    [{ species: 'Tapu Fini', ability: 'Misty Surge', item: 'Covert Cloak', moves: ["Nature's Madness", 'Protect', 'Calm Mind'] }],
  ], [throughBench ? 'team 123' : 'team 12', 'team 1'], [
    ['move 1', 'move 1'], ['switch 2', 'move 3'],
    ...(throughBench ? [['switch 3', 'move 3']] : []), ['move 1 zmove', 'move 2'],
  ], 0);
  const game = play(false);
  const sets = readOff(game);
  assert(game.observed.some(l => l.startsWith('|replace|p1a: Zoroark|')));
  assert.equal(sets[0][1].boxes.item, 'read');
  assert.equal(sets[0][1].item, 'Fightinium Z');
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 30 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));

  // After another teammate comes in, the user could be back in disguise.
  const later = readOff(play(true))[0];
  assert.equal(later[2].boxes.item, 'assumed');
};
