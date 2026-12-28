import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { inTodaysLines } from '../older-logs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

const { Battle, Teams } = createRequire(import.meta.url)('pokemon-showdown');
const { extractChannelMessages } = createRequire(import.meta.url)('pokemon-showdown/dist/sim/battle.js');

export default async ({ played, searchReplay }) => {
  // The replacement request sends the knockout before the delayed
  // attack can append [miss] to that already published move.
  const seed = '14,2,3,4';
  const check = async (choices, teams, move) => {
    const game = played('gen3ou', teams, choices[0], choices.slice(1), 0, seed);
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
    const published = extractChannelMessages(updates.join('\n'), [0])[0];
    assert(published.includes(move) && game.observed.includes(move + '|[miss]'));
    const observed = inTodaysLines(published);
    assert(verifiedReplay(observed, game.observed).match);
    const { built } = await searchReplay({ ...game, observed, known: [true, true], maxTrials: 3 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  };
  await check([['move 1', 'move 1'], ['switch 2', 'move 1'], ['move 1', 'move 2'], ['switch 3', '']], [
    [{ species: 'Jirachi', ability: 'Serene Grace', moves: ['Doom Desire'] },
      { species: 'Rattata', gender: 'M', level: 5, ability: 'Run Away', moves: ['Tail Whip'] },
      { species: 'Magneton', ability: 'Magnet Pull', moves: ['Thunderbolt'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled', 'Seismic Toss'] }],
  ], '|move|p2a: Blissey|Seismic Toss|p1a: Rattata');
  // A turn of switches alone leaves the preceding turn's move open.
  await check([['move 1', 'move 1'], ['move 2', 'move 1'], ['switch 2', 'switch 2']], [
    [{ species: 'Jirachi', ability: 'Serene Grace', moves: ['Doom Desire', 'Protect'] },
      { species: 'Magneton', ability: 'Magnet Pull', moves: ['Thunderbolt'] }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'] },
      { species: 'Starmie', ability: 'Natural Cure', moves: ['Recover'] }],
  ], '|move|p2a: Blissey|Soft-Boiled||[still]');
};
