import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Both opponents finish a hit on the same whole HP. The first
  // heals twice, with a spread hit and two poison losses in between.
  // A change on either side has to leave both recoveries possible.
  const check = async (seed, giver, first, second, guess, known) => {
    const evs = hp => hp ? { hp } : { spd: 4 };
    const game = played('gen9doublesou', [
      [{ species: 'Donphan', level: 25, ability: 'Sturdy', moves: ['Endeavor', 'Protect'], evs: evs(giver) },
        { species: 'Glimmora', ability: 'Toxic Debris', moves: ['Mortal Spin', 'Stealth Rock', 'Protect'],
          nature: 'Timid', evs: { spe: 252 } }],
      [{ species: 'Cresselia', ability: 'Levitate', moves: ['Trick Room', 'Lunar Blessing', 'Calm Mind'], evs: evs(second) },
        { species: 'Incineroar', ability: 'Intimidate', moves: ['Parting Shot'] },
        { species: 'Iron Hands', ability: 'Quark Drive', moves: ['Belly Drum', 'Protect', 'Swords Dance'], evs: evs(first) }],
    ], ['team 12', 'team 123'], [['move 2, move 2', 'move 1, move 1 2'], ['', 'switch 3'],
      ['move 1 2, move 1', 'move 2, move 1'], ['move 1 1, move 3', 'move 2, move 3']], Number(known), '1,2,3,' + seed);
    for (const set of game.sets.flat()) set.level ??= 100;
    const [[source], [recipient, , partner]] = game.sets;
    for (const set of known ? [recipient, partner] : [source, recipient, partner]) set.evs = { hp: guess, spd: 4 };
    const { built } = await searchReplay({ ...game, known: [known, false], maxTrials: 24 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  };
  await check(4, 8, 52, 92, 0, false);
  // Changing the donor first can require both recipients to move with it.
  await check(54, 80, 92, 4, 24, false);
  await check(65, 60, 152, 0, 252, false);
  await check(145, 124, 216, 64, 252, true);
};
