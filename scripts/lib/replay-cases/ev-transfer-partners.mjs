import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { inferSpreads } from '../inference/infer.mjs';
import { evSets } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';
import { legalSet } from '../replay-teams.mjs';

const { TeamValidator } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Many HP and Defence profiles share EV support. Counting them
  // separately used to force groups of adjacent transfer IVs. Neither
  // attack enters the hit, so check every pair against the validator.
  const play = ivs => played('gen9ou', [
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Body Slam'] }],
    [{ species: 'Zapdos', ability: 'Pressure', moves: ['Agility'], ivs }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
  const base = { hp: 23, def: 21, spd: 21, spe: 29, atk: 3, spa: 3 };
  const game = play(base);
  const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
  const r = await inferSpreads({ ...game, battleDate: '2026-03-08', sets: [game.sets[0], hidden], known: [true, false] });
  assert(r.complete && !r.warnings.length);
  const target = r.pokemon.find(p => p.id === 'p2:0');
  const validator = TeamValidator.get(game.formatid);
  const [set] = game.sets[1];
  assert(!target.contains(set.evs, set.nature, { ...base, atk: 29 }));
  let matched = 0;
  for (let atk = 0; atk <= 31; atk++) for (let spa = 0; spa <= 31; spa++) {
    const ivs = { ...base, atk, spa };
    if (!legalSet(validator, { ...set, ivs })) {
      assert(!target.contains(set.evs, set.nature, ivs), JSON.stringify(ivs));
      continue;
    }
    assert(verifiedReplay(game.observed, play(ivs).observed).match);
    assert(target.contains(set.evs, set.nature, ivs), JSON.stringify(ivs));
    matched++;
  }
  assert(matched > 1);
  const kn = r.knowledge.get(target.id);
  assert(evSets(kn) < evSets({ ...kn, ivTransferLinks: undefined }) / 2);
};
