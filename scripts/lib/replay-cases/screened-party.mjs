import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Gengar contributes the weaker hit. Through a screen its critical
  // looks stronger. Behind a substitute, two earlier hits show no HP.
  for (const screen of [true, false]) {
    const team = [
      { species: 'Weavile', ability: 'Pressure', moves: ['Beat Up'], evs: { atk: 252 }, nature: 'Adamant' },
      { species: 'Mudsdale', ability: 'Stamina', moves: ['Protect'] },
      { species: 'Gengar', ability: 'Cursed Body', moves: ['Protect'] },
    ];
    if (!screen) team.splice(1, 0, { species: 'Slaking', ability: 'Truant', moves: ['Protect'] });
    const game = played('gen9ou', [team, [
      { species: 'Mew', ability: 'Synchronize', item: 'Choice Scarf', evs: { spe: 252 }, moves: [screen ? 'Reflect' : 'Substitute'] },
    ]], [screen ? 'team 132' : 'team 1243', 'team 1'], [['move 1', 'move 1']], 0, screen ? '1,2,3,75' : '1,2,3,1');
    assert(game.observed.includes(screen ? '|-crit|p2a: Mew' : '|-activate|p2a: Mew|move: Substitute|[damage]'));
    const packedTeams = game.sets.map(team => Teams.pack(team));
    const { report } = await reconstruct({ ...game, packedTeams, maxVariants: 1 });
    assert(report.complete, JSON.stringify(report.diffs[0]));
  }
};
