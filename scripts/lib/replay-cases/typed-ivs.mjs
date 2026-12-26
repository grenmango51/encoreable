import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';
import { legalIvs, trainingFor } from '../replay-teams.mjs';
import { fitHits, readHits } from '../inference/hit-fit.mjs';

const { Battle, Teams, TeamValidator } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  const formatid = 'gen3ou', validator = TeamValidator.get(formatid), model = new Battle({ formatid });
  const training = { ...trainingFor(formatid), ivsOf: (set, stat) => legalIvs(validator, set, stat, 31) };
  const fight = (atk, seed) => played(formatid, [
    [{ species: 'Zapdos', ability: 'Pressure', nature: 'Timid', moves: ['Drill Peck', 'Hidden Power Ice'],
      ivs: { hp: 31, atk, def: 30, spa: 31, spd: 31, spe: 31 } }],
    [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled'], evs: { hp: 252, def: 252 } }],
  ], ['move 1', 'move 1'], [], 2, '1,2,3,' + seed);
  // The target's exact HP requires less Attack than zero EVs give
  // with the validator's initial IVs. The move still has to fit.
  const real = fight(2, 8), guess = fight(30, 4), { sets } = guess;
  const built = await reconstruct({ ...guess, packedTeams: sets.map(t => Teams.pack(t)) });
  assert(built.report.complete);
  const turns = splitTurns(battleLines(real.observed));
  const slots = sets.map(([set], s) => ({ s, i: 0, side: 'p' + (s + 1), name: set.species, pinned: s === 1 }));
  const { hits } = await readHits({ built }, slots, turns, 2, { turn: 1, index: turns[1].length });
  for (const [set] of sets) set.level = 100;
  const answer = fitHits(model, hits, sets, { training, fixed: () => true, steps: 1024 });
  assert.equal(answer.unfit, 0);
  const { patch } = answer[0];
  assert(patch.ivs.atk < 30);
  assert.deepEqual(model.dex.getHiddenPower(patch.ivs), model.dex.getHiddenPower(sets[0][0].ivs));
  model.destroy();
  const after = await reconstruct({ ...real, packedTeams: [Teams.pack([{ ...sets[0][0], ...patch }]), Teams.pack(sets[1])] });
  assert(after.report.complete);
};
