import assert from 'node:assert/strict';

export default async function ({ played, readOff, searchReplay }) {
  // A late hidden move lets the attacker go first but reverses the
  // two flinches. An ordinary move has to fit between them.
  // In the second game a guessed damage item also has to give way.
  const play = (stat, seed) => played('gen9doublesou', [
    [{ species: 'Dudunsparce', item: 'Choice Scarf', ability: 'Serene Grace', moves: ['Rock Slide'], nature: 'Jolly', evs: { spe: 252, [stat]: 252 } },
      { species: 'Whimsicott', ability: 'Prankster', moves: ['Dazzling Gleam'], nature: 'Timid', evs: { spe: 252 } }],
    [{ species: 'Glimmora', ability: 'Toxic Debris', moves: ['Mortal Spin'], nature: 'Modest', evs: { hp: 252 } },
      { species: 'Ogerpon-Wellspring', item: 'Wellspring Mask', ability: 'Water Absorb', moves: ['Ivy Cudgel', 'Counter'], nature: 'Jolly', evs: { hp: 252, spe: 100 } }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1 1']], 0, '1,2,3,' + seed);
  // The last game also needs to restore the low Attack IV
  // once the Band no longer supplies the damage.
  for (const [stat, maxTrials, seed, item] of [['hp', 12, 4, ''], ['atk', 24, 4, ''], ['atk', 14, 188, 'Choice Band']]) {
    const game = play(stat, seed);
    assert(game.observed.includes('|cant|p2b: Ogerpon|flinch'));
    assert(game.observed.includes('|cant|p2a: Glimmora|flinch'));
    const sets = readOff(game);
    sets.forEach((team, s) => team.forEach((set, i) => Object.assign(set, game.sets[s][i])));
    sets[0][0].item = item;
    if (item) Object.assign(sets[0][0], { ivs: { atk: 0 }, evs: { spe: 252 } });
    sets[1][1].evs = { hp: 252, spe: 252 };
    const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
}
