import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';
import { evKnowledge } from '../inference/evs.mjs';
import { evEvidence } from '../inference/evidence.mjs';

const { Teams, Dex } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  const game = played('gen9ou', [
    [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] }],
    [{ species: 'Clefable', ability: 'Unaware', moves: ['Calm Mind'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
  const { inputLog, report } = await reconstruct({ ...game, packedTeams: game.sets.map(team => Teams.pack(team)) });
  assert(report.complete);
  const training = { cap: 255, ivCap: 31, budget: 510 };
  const hidden = evKnowledge(training);
  // Two ways to reach 31. An odd investment still supplies 65,
  // and the planted maximum uses the top bit of the last IV mask.
  hidden.pairs.hp = Array(256).fill(0);
  hidden.pairs.hp[0] = hidden.pairs.hp[252] = 0x80000000;
  hidden.pairs.hp[124] = 1;
  hidden.pairs.hp[255] = 4;
  const knowledge = new Map([['p1:0', evKnowledge(training, true)], ['p2:0', hidden]]);
  const result = await evEvidence({ inputLog, observed: game.observed, channel: game.channel,
    knowledge, hidden: {}, natures: Dex.natures.all().map(n => n.name) });
  assert.deepEqual([...result.recs.find(r => r.id === 'p2:0').keys], [31, 65, 94]);
};
