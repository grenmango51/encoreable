import assert from 'node:assert/strict';

// One that flinched never showed what it chose. Where its Speed does not put it where it was, that
// had another priority, and one that turned into another chose among the moves it copied.
export default async ({ played, searchReplay, bench }) => {
  const game = played('gen9championsdoublesou', [
    [{ species: 'Ditto', ability: 'Imposter', evs: { hp: 32 }, moves: ['Transform'] }, { species: 'Kingambit', ability: 'Defiant', nature: 'Adamant', evs: { hp: 32, atk: 19, spe: 15 }, moves: ['Iron Head', 'Kowtow Cleave'] }, ...bench],
    [{ species: 'Incineroar', ability: 'Blaze', evs: { hp: 32 }, moves: ['Fake Out', 'Swords Dance'] }, { species: 'Mawile', ability: 'Hyper Cutter', evs: { hp: 32, spe: 4 }, moves: ['Iron Head', 'Sucker Punch', 'Protect'] }, ...bench],
  ], ['team 123456', 'team 123456'], [['move 2 1, move 1 2', 'move 1 1, move 3'], ['move 3, move 2 1', 'move 2, move 3']], 2);
  const at = text => game.observed.findIndex(line => line.startsWith(text));
  assert(at('|cant|p1a: Ditto|flinch') > 0 && at('|cant|p1a: Ditto|flinch') < at('|move|p1b: Kingambit|Iron Head'));
  assert(at('|move|p1b: Kingambit|Kowtow Cleave') < at('|move|p2a: Incineroar|Swords Dance'));
  const sets = structuredClone(game.sets);
  sets[0][1].evs = { ...sets[0][1].evs, atk: 32, spe: 0 };
  const { built, work } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify([built.report.diffs[0], work]));
};
