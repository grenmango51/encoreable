import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readHits, fitHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';
import { trainingFor } from '../replay-teams.mjs';

const { Battle } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Lowering Dondozo's Defence to fit both Body Press hits can
  // switch the earlier attacks from Special to Physical.
  const formatid = 'gen9ou', play = teams => played(formatid, teams, ['team 1', 'team 1'], [
    ['move 1 terastallize', 'move 1'], ['move 2', 'move 1'], ['move 2', 'move 2'], ['move 3', 'move 2'],
  ], 0, '1,2,3,5');
  const user = { species: 'Slowbro-Galar', ability: 'Regenerator', teraType: 'Dragon', item: 'Sitrus Berry',
    moves: ['Belly Drum', 'Shell Side Arm', 'Slack Off'] };
  const foe = { species: 'Dondozo', ability: 'Unaware', item: 'Leftovers', nature: 'Impish', moves: ['Curse', 'Body Press'] };
  const game = play([[{ ...user, nature: 'Bold', evs: { hp: 20, def: 228, spa: 152 }, ivs: { atk: 0 } }],
    [{ ...foe, evs: { hp: 236, def: 172, spd: 24 } }]]);
  const trial = play([[{ ...user, nature: 'Modest', evs: { hp: 68, def: 124, spa: 32 } }],
    [{ ...foe, evs: { hp: 248, def: 252, spd: 8 } }]]);
  const special = g => g.observed.filter(l => l.endsWith('|[anim] Shell Side Arm Special')).length;
  assert.equal(special(game), 2);
  assert.equal(special(trial), 2);
  const { sets } = trial, slots = sets.map(([set], s) => ({ s, i: 0, name: set.name, side: 'p' + (s + 1) }));
  const turns = splitTurns(battleLines(game.observed));
  const { hits, chains, paces } = await readHits({ built: trial }, slots, turns, 0, { turn: 4, index: turns[4].length - 1 });
  assert.equal(hits.length, 4);
  const model = new Battle({ formatid });
  try {
    for (const [set] of sets) set.level = 100;
    const edits = fitHits(model, hits, sets, { training: trainingFor(formatid), fixed: () => false, health: true, chains, paces, steps: 512 });
    assert.equal(edits.unfit, 0);
    assert(edits.length);
    for (const { slot: { s, i }, patch } of edits) Object.assign(sets[s][i], patch);
    assert.equal(special(play(sets)), 2);
  } finally { model.destroy(); }
};
