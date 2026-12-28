import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Removing the guessed confusion uncovers the attacker's guessed item.
  const game = played('gen9doublesou', [
    [{ species: 'Sylveon', ability: 'Pixilate', nature: 'Modest', evs: { spa: 252 }, moves: ['Hyper Voice', 'Calm Mind'] },
     { species: 'Slowbro', ability: 'Oblivious', moves: ['Amnesia'] }],
    [{ species: 'Snorlax', item: 'Wiki Berry', ability: 'Gluttony', nature: 'Relaxed', moves: ['Curse', 'Substitute'] },
     { species: 'Cresselia', ability: 'Levitate', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 2, move 1', 'move 2, move 1'], ['move 1, move 1', 'move 1, move 1']], 0);
  assert(game.observed.includes('|-enditem|p2a: Snorlax|Wiki Berry|[eat]'));
  const sets = readOff(game);
  Object.assign(sets[0][0], { ability: 'Pixilate', item: 'Throat Spray', nature: 'Modest' });
  sets[1][0].ability = 'Gluttony';
  for (const s of [0, 1]) sets[s][1] = game.sets[s][1];
  const { built } = await searchReplay({ ...game, battleDate: '2026-05-04', sets, known: [false, false], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
