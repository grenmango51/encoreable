import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // The target drops its own Defence. The move can print the exact
  // same line before the ability announces itself.
  // It can be the first change the ability prints or one of several.
  for (const [species, ability] of [['Armarouge', 'Weak Armor'], ['Klawf', 'Anger Shell']]) for (const seed of [1, 2]) {
    const game = played('gen9ou', [
      [{ species: 'Floatzel', ability: 'Swift Swim', moves: ['Liquidation'], item: 'Choice Band', nature: 'Adamant', evs: { atk: 252 } }],
      [{ species, ability, moves: ['Endure'], nature: 'Modest', evs: { hp: 4 } }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0, seed + ',2,3,4');
    assert.equal(game.observed.filter(l => l === `|-unboost|p2a: ${species}|def|1`).length, seed);
    const { report } = await reconstruct({ ...game, sampleSeed: seed === 1 ? 3 : 1,
      packedTeams: game.sets.map(team => Teams.pack(team)), directed: 0.03, maxProbes: 96,
      maxBacktracks: 0, maxDieBacktracks: 0, stopAtMismatch: true, fixedReadings: true });
    assert(report.complete, JSON.stringify(report.diffs[0]));
  }
};
