import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fitHits } from '../inference/hit-fit.mjs';
import { legalIvs, trainingFor } from '../replay-teams.mjs';

const { Battle, TeamValidator } = createRequire(import.meta.url)('pokemon-showdown');

// Zapdos hits for less than an Attack IV of 30 lets it. Its Hidden Power stays a Grass one down to an IV of 2, by steps of
// two, which is what many of them have.
export default () => {
  const formatid = 'gen3ou', model = new Battle({ formatid }), validator = TeamValidator.get(formatid);
  const training = { ...trainingFor(formatid), ivsOf: (set, stat) => legalIvs(validator, set, stat, 31) };
  const make = (species, ability, nature, moves, evs, ivs = {}) => ({ species, name: species, level: 100, ability, item: '', nature, moves,
    evs: { hp: 0, atk: 0, def: 0, spa: 0, spd: 0, spe: 0, ...evs }, ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31, ...ivs } });
  const zapdos = make('Zapdos', 'Pressure', 'Timid', ['Hidden Power Grass', 'Thunderbolt'], { spa: 252, spe: 252 }, { atk: 30, spa: 30 });
  const blissey = make('Blissey', 'Natural Cure', 'Bold', ['Soft-Boiled'], { hp: 252, def: 252 });
  const [one, other] = [zapdos, blissey].map(({ name }, s) => ({ s, i: 0, side: `p${s + 1}`, name, max: null }));
  const stat = (set, stat) => model.statModify(model.dex.species.get(set.species).baseStats, set, stat);
  const hit = { key: '1|1', turn: 1, index: 1, target: other, max: 714, top: 64, low: 0.85, takes: [45 / 714, 48 / 714],
    raises: { slot: one, stat: 'atk', species: 'Zapdos', value: stat(zapdos, 'atk') }, against: { slot: other, stat: 'def', species: 'Blissey', value: stat(blissey, 'def') } };
  const found = fitHits(model, [hit], [[zapdos], [blissey]], { training, fixed: () => true }), { ivs } = found.find(({ slot }) => slot === one)?.patch || {};
  assert.deepEqual([found.unfit, model.dex.getHiddenPower(ivs || {}).type], [0, 'Grass'], JSON.stringify(found));
  assert(ivs.atk < 30 && ivs.atk % 2 === 0, JSON.stringify(ivs));
  assert(!validator.validateSet({ ...zapdos, ivs }, {})?.length);
  // A lower power was needed for a previous hit. Changing Attack
  // must not quietly raise the unused IVs back to full power.
  const weaker = { ...zapdos, ivs: { ...zapdos.ivs, spd: 29, spe: 29 } };
  const refit = fitHits(model, [hit], [[weaker], [blissey]], { training, fixed: () => true });
  const changed = refit.find(({ slot }) => slot === one).patch.ivs;
  assert.equal(refit.unfit, 0);
  assert.deepEqual(model.dex.getHiddenPower(changed), model.dex.getHiddenPower(weaker.ivs));
  // The retry may trade that power for another spread of the same
  // type. Only a replay of every hit can accept the new power.
  const retry = fitHits(model, [hit], [[weaker], [blissey]], { training, fixed: () => true, refitPower: true });
  const alternative = model.dex.getHiddenPower(retry.find(({ slot }) => slot === one).patch.ivs);
  assert.equal(alternative.type, 'Grass');
  assert.notEqual(alternative.power, model.dex.getHiddenPower(weaker.ivs).power);
  model.destroy();
};
