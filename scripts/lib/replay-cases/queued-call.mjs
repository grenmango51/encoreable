import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay, spare }) => {
  // The target never announces its choice. The copied attack can
  // knock it out or drag it away before it moves.
  const check = async (user, foe, mega, bench) => {
    const game = played('gen9nationaldex', [
      [{ ...user, nature: 'Jolly', evs: { atk: 252, spe: 252 }, moves: ['Me First'] }],
      [foe, ...bench],
    ], ['team 1', bench.length ? 'team 12' : 'team 1'], [[mega ? 'move 1 mega' : 'move 1', 'move 1']], 0);
    const [caller, target] = readOff(game);
    assert.deepEqual(target[0].boxes.assumedMoves, foe.moves);
    assert(!caller[0].moves.includes(foe.moves[0]));
    assert(!game.observed.some(l => l.startsWith('|move|p2a:')));
    const { built } = await searchReplay({ ...game, sets: [game.sets[0], target], known: [true, false], maxTrials: 6 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  };
  await check({ species: 'Absol', ability: 'Super Luck', item: 'Absolite' },
    { species: 'Urshifu-Rapid-Strike', ability: 'Unseen Fist', moves: ['Trailblaze'], level: 30 }, true, []);
  await check({ species: 'Talonflame', ability: 'Flame Body' },
    { species: 'Garchomp', ability: 'Rough Skin', item: 'Rocky Helmet', moves: ['Dragon Tail'] }, false, [spare]);
};
