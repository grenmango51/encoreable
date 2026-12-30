import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';
import { legalSet } from '../replay-teams.mjs';

const { TeamValidator } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  const play = ivs => played('gen9ou', [
    [{ species: 'Goodra', ability: 'Sap Sipper', moves: ['Dragon Claw', 'Dragon Pulse'], nature: 'Quiet',
      evs: { atk: 252, spa: 252 } }],
    [{ species: 'Ting-Lu', ability: 'Vessel of Ruin', moves: ['Rest'], evs: { hp: 4 }, ivs }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1']], 1);
  const game = play({}), other = play({ atk: 30, spa: 30, spe: 30 });
  assert(verifiedReplay(game.observed, other.observed).match);
  const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed' } }));
  const r = await inferSpreads({ ...game, battleDate: '2026-03-08', sets: [game.sets[0], hidden], known: [true, false] });
  assert(r.complete && !r.warnings.length);
  const target = r.pokemon.find(p => p.id === 'p2:0');
  for (const { sets } of [game, other]) {
    const [set] = sets[1];
    assert(target.contains(set.evs, set.nature, set.ivs));
  }
  // With both defences and a hidden item the full join is too
  // large. Even its projection rules out this impossible origin.
  const [set] = game.sets[1], ivs = TeamValidator.fillStats(null, 30);
  assert(!legalSet(TeamValidator.get(game.formatid), { ...set, ivs }));
  assert(!target.contains(set.evs, set.nature, ivs));
};
