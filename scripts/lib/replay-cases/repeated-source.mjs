import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Donphan', level: 25, ability: 'Sturdy', moves: ['Endeavor'], evs: { hp: 48 } },
      { species: 'Amoonguss', ability: 'Regenerator', moves: ['Growth'] }],
    [{ species: 'Iron Hands', ability: 'Quark Drive', moves: ['Swords Dance'], evs: { hp: 88 } },
      { species: 'Cresselia', ability: 'Levitate', moves: ['Calm Mind'], evs: { hp: 252 } }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1'], ['move 1 2, move 1', 'move 1, move 1']], 0);
  assert(game.observed.includes('|-damage|p2a: Iron Hands|20/100'));
  assert(game.observed.includes('|-damage|p2b: Cresselia|21/100'));
  for (const set of game.sets.flat()) {
    set.level ??= 100;
    set.evs = {};
  }
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
