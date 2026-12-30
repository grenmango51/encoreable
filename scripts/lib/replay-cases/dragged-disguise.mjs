import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played, searchReplay }) => {
  // Both possible draws print Decidueye. The next turn reveals
  // who was dragged in, after the search has left the draw behind.
  const drag = follow => played('gen9ou', [
    [{ species: 'Hippowdon', ability: 'Sand Force', moves: ['Roar', follow] }],
    [{ species: 'Hawlucha', ability: 'Unburden', moves: ['Swords Dance'] },
      { species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Nasty Plot'] },
      { species: 'Decidueye', ability: 'Long Reach', moves: ['Leaf Blade'] }],
  ], ['team 1', 'team 123'], [['move 1', 'move 1'], ['move 2', 'move 1']], 0, '2,2,3,4');
  const game = drag('Crunch');
  assert(game.observed.some(l => l.startsWith('|drag|p2a: Decidueye|')));
  assert(game.observed.some(l => l.startsWith('|replace|p2a: Zoroark|')));
  const packedTeams = game.sets.map(t => Teams.pack(t));
  const { report } = await reconstruct({ ...game, packedTeams, maxVariants: 1, maxBacktracks: 0, maxDieBacktracks: 0 });
  assert(report.complete, JSON.stringify(report.diffs[0]));

  // Even with no public replacement, this trial assigned the next
  // move to the disguised Pokémon. Its draw must agree with the plan.
  const hidden = drag('Slack Off');
  assert(!hidden.observed.some(l => l.startsWith('|replace|')));
  assert(hidden.observed.some(l => l.startsWith('|move|p2a: Decidueye|Nasty Plot|')));
  const trial = await reconstruct({ ...hidden, packedTeams: hidden.sets.map(t => Teams.pack(t)),
    maxVariants: 1, maxBacktracks: 0, maxDieBacktracks: 0, fixedReadings: true, stopAtMismatch: true });
  assert(trial.report.complete, JSON.stringify(trial.report.diffs[0]));

  // The actual teammate can be the right draw instead. A guessed
  // item gives its entrance away before its first move does.
  const real = played('gen9ou', [
    [{ species: 'Hippowdon', ability: 'Sand Force', moves: ['Roar', 'Slack Off'] }],
    [{ species: 'Hawlucha', ability: 'Unburden', moves: ['Swords Dance'] },
      { species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Nasty Plot'] },
      { species: 'Iron Valiant', ability: 'Quark Drive', moves: ['Calm Mind'] }],
  ], ['team 1', 'team 123'], [['move 1', 'move 1'], ['move 2', 'move 1']], 0, '3,2,3,4');
  assert(real.observed.some(l => l.includes('|Calm Mind|')));
  Object.assign(real.sets[1][2], { item: 'Booster Energy', boxes: { item: 'assumed' } });
  const { built } = await searchReplay({ ...real, known: [true, false], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
