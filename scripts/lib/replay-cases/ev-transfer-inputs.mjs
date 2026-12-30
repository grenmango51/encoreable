import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { inferSpreads } from '../inference/infer.mjs';
import { evKnowledge, evSets, intersectEVs } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';
import { legalSet, trainingFor } from '../replay-teams.mjs';

const { TeamValidator } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  await check(played, 'gen9ou', { species: 'Zamazenta', ability: 'Dauntless Shield', moves: ['Iron Defense'] });
  await check(played, 'gen9nationaldex', { species: 'Tapu Koko', ability: 'Electric Surge', moves: ['Protect'] });
};

async function check(played, format, member) {
  const play = ivs => played(format, [
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Calm Mind'] }],
    [{ ...member, ivs }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
  // One alternative needs the transfer source. The other can
  // come from either source and must be counted only once.
  const transfer = { hp: 29, atk: 29, def: 29, spa: 29, spd: 29, spe: 30 };
  const game = play({}), other = play(transfer);
  assert(verifiedReplay(game.observed, other.observed).match);
  const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
  const r = await inferSpreads({ ...game, battleDate: '2026-03-08', sets: [game.sets[0], hidden], known: [true, false] });
  assert(r.complete && !r.warnings.length);
  const target = r.pokemon.find(p => p.id === 'p2:0');
  const validator = TeamValidator.get(game.formatid);
  const [set] = game.sets[1];
  const stats = Object.keys(transfer), kn = r.knowledge.get(target.id);
  const pinned = evKnowledge(trainingFor(game.formatid));
  // Both IVs can each occur on a transfer and still fail together.
  // Check every assignment and the count after intersecting a pin.
  const inputs = stats.map(s => s === 'hp' ? [29, 30, 31] : [27, 29, 31]);
  let kept = 0, tried = 0;
  function check(ivs, j) {
    if (j < inputs.length) {
      for (const iv of inputs[j]) check({ ...ivs, [stats[j]]: iv }, j + 1);
      return;
    }
    const legal = legalSet(validator, { ...set, ivs });
    assert.equal(target.contains(set.evs, set.nature, ivs), legal);
    kept += legal;
    tried++;
  }
  check({}, 0);
  assert(kept && kept < tried);
  for (const [j, s] of stats.entries()) {
    const mask = inputs[j].reduce((n, iv) => n | (1 << iv), 0) >>> 0;
    pinned.pairs[s] = Array(pinned.cap + 1).fill(mask);
  }
  const total = evSets(pinned);
  intersectEVs(pinned, kn);
  assert(Math.abs(evSets(pinned) / total - kept / tried) < 1e-12);
}
