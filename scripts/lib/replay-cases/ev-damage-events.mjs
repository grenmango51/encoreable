import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';
import { clearCensus, takeCensus } from '../inference/census.mjs';
import { EV_INPUTS, evEvidence } from '../inference/evidence.mjs';

const { Teams, Dex } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // The actual hit leaves the target standing. A hidden survival
  // item distinguishes some HP inputs. The empty slot does not.
  // Preparation can already rule out a handler under one assignment
  // of the survival item. Exercise the HP cache independently on two
  // options that leave this hit unchanged.
  for (const item of ['Focus Sash', '']) {
    const game = played('gen9ou', [
      [{ species: 'Jolteon', ability: 'Volt Absorb', moves: ['Thunderbolt'], evs: { spa: 252, spe: 252 } }],
      [{ species: 'Corviknight', ability: 'Pressure', moves: ['Drill Peck'],
        item, nature: 'Calm', evs: { spe: 1 } }],
    ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1, '1,2,3,4');
    const { inputLog, report } = await reconstruct({ ...game, packedTeams: game.sets.map(team => Teams.pack(team)) });
    assert(report.complete);
    clearCensus();
    const result = await evEvidence({ ...game, inputLog, natures: Dex.natures.all().map(n => n.name),
      knowledge: new Map([['p1:0', { known: true }], ['p2:0', { known: false }]]),
      hidden: { 'p2:0': { items: ['', item || 'Leftovers'], abilities: ['Pressure'] } },
    });
    if (!item) assert(takeCensus().counts['Damage events independent of HP'] > 0);
    const rec = result.recs.find(r => r.id === 'p2:0');
    const support = rec.natureSupport.get('Calm').spd;
    assert(support[31 * EV_INPUTS + 31]);
    assert(!support[94 * EV_INPUTS + 94]);
  }
};
