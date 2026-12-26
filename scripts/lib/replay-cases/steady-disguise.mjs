import assert from 'node:assert/strict';
import { searchReadings } from '../inference/infer.mjs';

export default async ({ played, readOff }) => {
  // Either time Great Tusk comes in at full HP it can have been Zoroark. What the rocks take
  // says which, and a teammate that heals as it leaves says nothing about either.
  const game = played('gen9ou', [
    [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] },
      { species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Taunt'] },
      { species: 'Great Tusk', ability: 'Protosynthesis', moves: ['Taunt'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Stealth Rock', 'Seismic Toss', 'Calm Mind'] }],
  ], ['team 123', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2'], ['switch 2', 'move 3'], ['switch 2', 'move 3'], ['switch 3', 'move 3']], 0);
  const costs = game.observed.filter(line => /^\|-damage\|p1a: Great Tusk\|.*Stealth Rock/.test(line));
  assert.equal(costs.length, 2, game.observed.join('\n'));
  assert.notEqual(costs[0], costs[1]);
  const { built, work } = await searchReadings({ ...game, sets: readOff(game), known: [false, false], maxTrials: 260 });
  if (!built.report.complete) console.log('OVER LOST', `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
};
