import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { clearCensus, takeCensus } from '../inference/census.mjs';
import { freshKnowledge, keyOf } from '../inference/knowledge.mjs';
import { evidencePass } from '../inference/evidence.mjs';

const { Dex } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // A preparation can change the incoming amount. Some of these
  // amounts are lethal for only part of the target's HP range.
  for (const [item, wide, bundled] of [['', true], ['Focus Sash', true], ['Focus Band', false], ['Focus Band', true], ['', true, true]]) {
    const game = played('gen9championsnationaldex', [
      [{ species: 'Feraligatr', ability: 'Torrent', evs: { spa: 32, spe: 32 }, moves: ['Ice Beam'] }],
      [{ species: 'Garchomp', ability: 'Rough Skin', item, evs: { hp: 32, spd: 32 }, moves: ['Swords Dance'] }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
    const dex = Dex.forFormat(game.formatid);
    const target = freshKnowledge(game.sets[1][0], false);
    target.keys.fill(0);
    for (const hp of [24, 28, 32]) target.keys[keyOf(hp, 0, 32)] = 1;
    const knowledge = new Map([['p1:0', freshKnowledge({}, false, false, dex)], ['p2:0', target]]);
    clearCensus();
    const items = wide ? ['', 'Magnet', 'Never-Melt Ice'] : ['', 'Magnet'];
    // A bundle cannot attribute our own reads by file. Mistaking the
    // slot check for a simulator lookup tries each inert item separately
    // and exhausts this hit's preparation budget.
    if (bundled) items.push('Sun Stone', 'Water Stone', 'Leaf Stone', 'Fire Stone', 'Dusk Stone',
      'Shiny Stone', 'Moon Stone', 'Ice Stone', 'Thunder Stone');
    const capture = Error.captureStackTrace;
    let pass;
    try {
      if (bundled) Error.captureStackTrace = undefined;
      pass = await evidencePass({ ...game, knowledge, cache: new Map(), natureHits: { project: true },
        hidden: { 'p1:0': { items, abilities: ['Torrent', 'Sheer Force'] } },
      });
    } finally { Error.captureStackTrace = capture; }
    assert.equal(pass.cutoff, null);
    const { counts } = takeCensus();
    const chance = item === 'Focus Band';
    assert.equal(Boolean(counts['prepared Damage events read with both chance outcomes']), chance && !wide);
    assert.equal(Boolean(counts['hits read under alternate move preparations']), !chance || !wide);
    // Reuse the index across target HPs, with and without a survival tag.
    assert.equal(Boolean(counts['prepared HP rows merged by packed value']), !chance || !wide);
    assert.equal(Boolean(counts['Damage events shared without handlers or different dice']), !item);
    assert(pass.recs[0].flat.spa[32]);
    assert(pass.recs[1].keys.includes(keyOf(32, 0, 32)));
  }
};
