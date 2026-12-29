import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const check = async (target, guesses, first) => {
    const game = played('gen9ou', [
      [{ species: 'Raging Bolt', ability: 'Protosynthesis', nature: 'Modest', evs: { hp: 252, spa: 252 },
        moves: first ? ['Thunderclap', first] : ['Thunderclap'] }],
      [target],
    ], ['team 1', 'team 1'], [[first ? 'move 2' : 'move 1', 'move 1'], ['move 1', 'move 2']], 0);
    assert(game.observed.includes(`|faint|p2a: ${target.species}`));
    const set = game.sets[1][0];
    set.moves = [target.moves[0], ...guesses];
    set.boxes = { standIns: guesses };
    const { built } = await searchReplay({ ...game, known: [true, false], maxTrials: 6 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  };
  // The only known attack is disabled after the first turn.
  await check({ species: 'Tinkaton', ability: 'Mold Breaker', level: 60, moves: ['Gigaton Hammer', 'Play Rough'] },
    ['Encore'], 'Calm Mind');
  // The first several trial attacks all outrun Thunderclap here.
  await check({ species: 'Talonflame', ability: 'Gale Wings', moves: ['Tailwind', 'Flare Blitz'] },
    ['Defog', 'Roost', 'Will-O-Wisp']);
};
