import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay, spare, bench }) => {
  // With Prankster from its partner, Thunder Wave would have put
  // Regigigas before Shadow Sneak. Its hidden attack goes between
  // the two other moves although it started with the same priority.
  const evs = { hp: 32, spe: 32 };
  const last = [spare, ...bench.slice(1)];
  const game = played('gen9championsvgc2026regmd', [
    [{ species: 'Regigigas', ability: 'Slow Start', moves: ['Thunder Wave', 'Body Press'], evs },
      { species: 'Banette', ability: 'Frisk', item: 'Banettite', moves: ['Skill Swap', 'Shadow Sneak'], evs }, ...last],
    [{ species: 'Baxcalibur', ability: 'Thermal Exchange', moves: ['Protect', 'Swords Dance'], evs: { hp: 32 } },
      { species: 'Venusaur', ability: 'Overgrow', moves: ['Sleep Powder', 'Protect'], evs }, ...last],
  ], ['team 1234', 'team 1234'], [
    ['move 1 +1, move 1 -1 mega', 'move 1, move 1 +1'],
    ['move 2 +1, move 2 +2', 'move 2, move 2'],
  ], 2, '1,2,3,1');
  assert(game.observed.includes('|cant|p1a: Regigigas|slp'));
  const [hidden] = readOff(game);
  hidden.forEach((set, i) => Object.assign(set, game.sets[0][i]));
  hidden[0].moves = ['Thunder Wave'];
  const { built, work } = await searchReplay({ ...game, sets: [hidden, game.sets[1]], known: [false, true], maxTrials: 12 });
  assert(built.report.complete, JSON.stringify([built.report.diffs, work]));
};
