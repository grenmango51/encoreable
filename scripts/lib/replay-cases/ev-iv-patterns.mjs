import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { inferSpreads } from '../inference/infer.mjs';
import { evSets } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';
import { legalSet } from '../replay-teams.mjs';

const { TeamValidator } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  const play = ivs => played('gen9ou', [
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
    [{ species: 'Ting-Lu', ability: 'Vessel of Ruin', moves: ['Rest'], ivs }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
  const game = play({}), other = play({ atk: 8, def: 21, spa: 19 });
  assert(verifiedReplay(game.observed, other.observed).match);
  const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
  const r = await inferSpreads({ ...game, battleDate: '2026-03-08', sets: [game.sets[0], hidden], known: [true, false] });
  assert(r.complete && !r.warnings.length);
  const target = r.pokemon.find(p => p.id === 'p2:0');
  for (const { sets } of [game, other]) {
    const [set] = sets[1];
    assert(target.contains(set.evs, set.nature, set.ivs));
  }
  // No individual IV is ruled out. Compare the joint choices and
  // their multiplicities with full set validation on this quiet turn.
  const validator = TeamValidator.get(game.formatid);
  const [set] = game.sets[1], stats = Object.keys(target.ivs);
  assert.equal(stats.length, 6);
  for (const s of stats) assert.equal(target.ivs[s].count, 32);
  let kept = 0;
  for (let n = 0; n < 64; n++) {
    const ivs = Object.fromEntries(stats.map((s, j) => [s, n & (1 << j) ? 31 : 30]));
    const legal = legalSet(validator, { ...set, ivs });
    assert.equal(target.contains(set.evs, set.nature, ivs), legal);
    if (legal) kept += 31 ** stats.filter(s => ivs[s] !== 31).length;
  }
  const kn = r.knowledge.get(target.id);
  const fraction = evSets(kn) / evSets({ ...kn, ivClasses: null });
  assert(Math.abs(fraction - kept / 32 ** 6) < 1e-12);
};
