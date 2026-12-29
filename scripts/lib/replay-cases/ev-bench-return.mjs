import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { acceptsEVs } from '../inference/evs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  const match = (hp, def, healing = false) => played('gen9ou', [
    [{ species: 'Salamence', ability: 'Intimidate', nature: 'Timid',
      evs: { spa: 252, spe: 252 }, moves: ['Earthquake', 'Protect'] }],
    [{ species: healing ? 'Slowbro' : 'Snorlax', ability: healing ? 'Regenerator' : 'Immunity',
      evs: { hp, def }, nature: 'Calm', moves: ['Amnesia'] },
      { species: 'Furret', ability: 'Run Away', moves: ['Protect'] }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 2', 'switch 2'], ['move 1', 'switch 2']], 1, '1,2,3,2');
  const read = async game => {
    const result = await inferSpreads({ ...game, known: [true, false] });
    assert(result.complete);
    assert.deepEqual(result.warnings, []);
    return result.knowledge.get('p2:0');
  };
  const game = match(252, 0), kn = await read(game);
  for (const [hp, def] of [[252, 0], [236, 4], [248, 0]]) {
    assert(verifiedReplay(game.observed, match(hp, def).observed).match);
    assert(acceptsEVs(kn, { hp, def }, 'Calm', {}));
  }
  // The first hit can leave 358 to 361 HP with these inputs.
  // All display 77%, but no second roll then reaches 50%.
  assert(!acceptsEVs(kn, { hp: 32, def: 96 }, 'Calm', {}));

  // A silent heal changed the display, so the first hit's
  // endpoints must not be used as the starts for the next hit.
  const healed = match(252, 0, true);
  assert.deepEqual(healed.observed.filter(l => l.startsWith('|switch|p2a: Slowbro|') ||
    l.startsWith('|-damage|p2a: Slowbro|')).map(l => l.split('|').at(-1)), ['100/100', '80/100', '100/100', '78/100']);
  assert(acceptsEVs(await read(healed), { hp: 252, def: 0 }, 'Calm', {}));
};
