import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { verifiedReplay } from '../reconstruct.mjs';

const { Battle, Teams } = createRequire(import.meta.url)('pokemon-showdown');

const { extractChannelMessages } = createRequire(import.meta.url)('pokemon-showdown/dist/sim/battle.js');

export default async ({ played, searchReplay }) => {
  const seed = '1,2,3,1', choices = [['team 1', 'team 12'], ['move 1', 'move 1'], ['move 1', 'switch 2'], ['move 1', 'move 1']];
  const game = played('gen9nationaldex', [
    [{ species: 'Amoonguss', ability: 'Regenerator', moves: ['Bide'] }],
    [{ species: 'Ampharos', ability: 'Static', moves: ['Zap Cannon'] },
      { species: 'Ninetales', ability: 'Flash Fire', moves: ['Will-O-Wisp'] }],
  ], choices[0], choices.slice(1), 0, seed);
  const updates = [];
  const battle = new Battle({ formatid: game.formatid, seed,
    p1: { name: 'A', team: Teams.pack(game.sets[0]) }, p2: { name: 'B', team: Teams.pack(game.sets[1]) },
    send(type, data) { if (type === 'update') updates.push(...data); },
  });
  for (const pair of choices) {
    battle.makeChoices(...pair);
    battle.sendUpdates();
  }
  battle.destroy();
  const published = extractChannelMessages(updates.join('\n'), [0])[0], at = game.observed.indexOf('|move|p2a: Ampharos|Zap Cannon||[miss]|[still]');
  const miss = '|move|p2a: Ampharos|Zap Cannon|p1a: Amoonguss|[miss]';
  assert(at >= 0 && published[at] === miss);
  assert(verifiedReplay(published, game.observed).match);
  assert(!verifiedReplay(published.with(at, miss.replace('Amoonguss', 'Ninetales')), game.observed).match);
  assert(!verifiedReplay(published.slice(0, at + 2), game.observed.slice(0, at + 2)).match);
  for (const observed of [published, game.observed]) {
    const { built } = await searchReplay({ ...game, observed, known: [true, true], maxTrials: 3 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
