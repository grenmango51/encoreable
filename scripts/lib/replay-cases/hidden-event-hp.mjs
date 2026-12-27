import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { clearCensus, takeCensus } from '../inference/census.mjs';
import { freshKnowledge } from '../inference/knowledge.mjs';
import { evidencePass } from '../inference/evidence.mjs';

const { Dex } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played, spare, bench }) => {
  const seed = '1,2,3,4', lead = ['team 123456', 'team 123456'], turn = ['move 1', 'move 1'];
  const game = played('gen9championsou', [
    [{ species: 'Feraligatr', ability: 'Torrent', evs: { spa: 12, spe: 32 }, moves: ['Ice Beam'] }, ...bench, spare],
    [{ species: 'Salamence', ability: 'Intimidate', evs: { hp: 32, spd: 32 }, moves: ['Roost'] }, ...bench, spare],
  ], lead, [turn], 1, seed);
  const dex = Dex.forFormat(game.formatid);
  const knowledge = new Map(game.sets.flatMap((team, s) => team.map((set, i) => {
    const known = s === 0 || i !== 0;
    return [`p${s + 1}:${i}`, freshKnowledge(known ? set : {}, known, false, dex)];
  })));
  // Some HP inputs make this amount lethal. Across the others the
  // same simulator answer may serve many maxima and current HPs.
  clearCensus();
  const pass = await evidencePass({ ...game, knowledge, cache: new Map(), natureHits: { project: 'p2:0' },
    hidden: { 'p2:0': { items: ['', 'Leftovers'], abilities: ['Intimidate'] } },
  });
  assert.equal(pass.cutoff, null);
  assert(takeCensus().counts['Damage events independent of HP'] > 0);
  const support = pass.recs.find(r => r.id === 'p2:0').natureSupport.get('Serious').spd;
  assert(support[32 * 33 + 32]);
  assert(!support[0]);
};
