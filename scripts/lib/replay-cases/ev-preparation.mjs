import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { evEvidence, EV_INPUTS } from '../inference/evidence.mjs';
import { clearCensus, takeCensus } from '../inference/census.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

const { Battle, Teams, Dex } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // More alternatives than the full HP-table reader will try. One
  // holder can toss a coin at Damage even when nothing is announced.
  const items = ['', 'Babiri Berry', 'Occa Berry', 'Wacan Berry', 'Focus Band',
    'Focus Sash', 'Shuca Berry', 'Safety Goggles', 'Chople Berry', 'Rindo Berry'];
  const seed = '1,2,3,4', lead = ['team 1', 'team 1'], turn = ['move 1', 'move 1'];
  const play = (item, hp) => played('gen9ou', [
    [{ species: 'Infernape', ability: 'Blaze', moves: ['Grass Knot'], evs: { spa: 252 } }],
    [{ species: 'Umbreon', ability: 'Synchronize', moves: ['Moonlight'], item,
      nature: 'Calm', evs: { hp, spd: 252 } }],
  ], lead, [turn], 1, seed);
  const game = play('', 248);
  const battle = new Battle({ formatid: game.formatid, seed,
    p1: { name: 'A', team: Teams.pack(game.sets[0]) }, p2: { name: 'B', team: Teams.pack(game.sets[1]) },
  });
  battle.makeChoices(...lead);
  battle.makeChoices(...turn);
  const inputLog = battle.inputLog.slice();
  battle.destroy();
  clearCensus();
  const result = await evEvidence({ ...game, inputLog, natures: Dex.natures.all().map(n => n.name),
    knowledge: new Map([['p1:0', { known: true }], ['p2:0', { known: false }]]),
    hidden: { 'p2:0': { items, abilities: ['Synchronize'] } },
  });
  // One branch reads neither HP field. The other can depend on the
  // current HP, and another item can ask about the maximum too.
  assert(takeCensus().counts['EV Damage events reused'] > 0);
  const support = result.recs.find(r => r.id === 'p2:0').natureSupport?.get('Calm')?.spd;
  assert(support && support.includes(0));
  for (const [item, hp] of [['', 248], ['Focus Sash', 248], ['Occa Berry', 244], ['Focus Band', 248]]) {
    assert(verifiedReplay(game.observed, play(item, hp).observed).match);
    assert(support[(31 + hp / 4) * EV_INPUTS + 94]);
  }
};
