import assert from 'node:assert/strict';

const foes = [{ species: 'Blissey', ability: 'Healer', moves: ['Calm Mind'] }, { species: 'Umbreon', ability: 'Inner Focus', moves: ['Calm Mind'] }];
// A guessed herb announces itself where the next line has dice of its own. Without the herb that line
// still comes out another way, so the herb only goes once those dice are found as well.
export default async ({ played, searchReplay, bench }) => {
  const rest = [{ species: 'Milotic', ability: 'Marvel Scale', moves: ['Protect'], evs: { hp: 5 } }, ...bench.slice(1, 4), { species: 'Garchomp', ability: 'Rough Skin', moves: ['Protect'], evs: { hp: 3 } }];
  for (const { game, s, shown } of [
    // Whom the move is aimed at is one of them, and whom it misses another.
    { s: 1, shown: '|move|p2b: Dragonite|Heat Wave|p1b: Umbreon|[spread] p1a', game: played('gen9doublesou',
      [foes, [{ species: 'Sneasler', ability: 'Unburden', moves: ['Close Combat'], evs: { spe: 252 } }, { species: 'Dragonite', ability: 'Inner Focus', moves: ['Heat Wave'] }]],
      ['team 12', 'team 12'], [['move 1, move 1', 'move 1 2, move 1']], 0, '1,2,3,8') },
    // How long a sleep lasts is drawn when it begins, in Champions from a list of lengths.
    { s: 0, shown: '|-curestatus|p2a: Slowbro|slp', game: played('gen9championsbssregmd',
      [[{ species: 'Venusaur', ability: 'Overgrow', moves: ['Sleep Powder', 'Leaf Storm'], evs: { spe: 32 } }, ...rest], [{ species: 'Slowbro', ability: 'Own Tempo', moves: ['Calm Mind'], evs: { hp: 32, spd: 32 } }, ...rest]],
      ['team 123', 'team 123'], [['move 1', 'move 1'], ['move 2', 'move 1'], ['move 2', 'move 1']], 0, '1,2,3,5') },
  ]) {
    assert(game.observed.some(line => line.startsWith(shown)), shown);
    const sets = structuredClone(game.sets);
    Object.assign(sets[s][0], { item: 'White Herb', boxes: { ...sets[s][0].boxes, item: 'assumed' } });
    const { built, work } = await searchReplay({ ...game, sets, known: [s === 1, s === 0], maxTrials: 6 });
    assert(built.report.complete, JSON.stringify([shown, built.report.diffs[0], work]));
  }
};
