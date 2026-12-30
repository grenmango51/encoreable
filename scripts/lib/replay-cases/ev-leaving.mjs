import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  const match = (hp, def, seed) => played('gen9ou', [
    [{ species: 'Salamence', ability: 'Intimidate', nature: 'Jolly', evs: { atk: 252, spe: 252 }, moves: ['Earthquake', 'Protect'] }],
    [{ species: 'Toxapex', ability: 'Regenerator', evs: { hp, def }, nature: 'Calm', moves: ['Toxic Spikes'] },
     { species: 'Furret', ability: 'Run Away', moves: ['Protect'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 2', 'switch 2'], ['move 1', 'switch 2']], 1, '1,2,3,' + seed);
  const read = async game => {
    const result = await inferSpreads({ ...game, known: [true, false] });
    assert(result.complete);
    assert.deepEqual(result.warnings, []);
    return result.knowledge.get('p2:0');
  };
  const game = match(252, 164, 2), kn = await read(game);
  assert(verifiedReplay(game.observed, match(164, 204, 82).observed).match);
  const kept = (hp, def) => acceptsEVs(kn, { hp, def }, 'Calm', { hp: 31, def: 31 });
  assert(kept(252, 164) && kept(164, 204));
  // Each attack fits separately, but the first leaves 138 HP.
  // The switch cannot take that exact starting point from 52% to 86%.
  assert(!kept(116, 252));

  // The heal tells nothing about the initial owner of the ability.
  const swapped = played('gen9nationaldex', [
    [{ species: 'Slowking', ability: 'Regenerator', nature: 'Modest', evs: { spa: 252, spe: 252 },
      moves: ['Psychic', 'Protect', 'Skill Swap'] }],
    [{ species: 'Torkoal', ability: 'White Smoke', evs: { hp: 252, spd: 112 }, nature: 'Calm', moves: ['Iron Defense'] },
     { species: 'Furret', ability: 'Run Away', moves: ['Protect'] }],
  ], ['team 1', 'team 12'], [['move 3', 'move 1'], ['move 1', 'move 1'], ['move 2', 'switch 2'], ['move 1', 'switch 2']], 1, '1,2,3,3');
  assert(acceptsEVs(await read(swapped), { hp: 252, spd: 112 }, 'Calm', { hp: 31, spd: 31 }));
};
