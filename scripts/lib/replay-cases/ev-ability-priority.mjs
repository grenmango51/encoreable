import assert from 'node:assert/strict';
import { inferSpreads } from '../inference/infer.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played }) => {
  const play = (species, ability, move) => played('gen9ou', [
    [{ species: 'Electrode', ability: 'Static', moves: ['Charge'], evs: { spe: 252 }, nature: 'Timid' }],
    [{ species, ability, moves: [move], evs: { spe: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 1);
  const read = async game => {
    const hidden = game.sets[1].map(s => ({ ...s, boxes: { item: 'assumed', ability: 'assumed' } }));
    const r = await inferSpreads({ ...game, sets: [game.sets[0], hidden], known: [true, false] });
    assert(r.complete && !r.warnings.length);
    const { abilities } = r.equipment.get('p2:0');
    assert(abilities.includes(game.sets[1][0].ability));
    return abilities;
  };
  // Two silent abilities agree on one order. The opposite order
  // needs the third even with the item and Speed left open.
  const test = ability => play('Grimmsnarl', ability, 'Bulk Up');
  const first = test('Prankster'), last = test('Pickpocket');
  assert(!verifiedReplay(first.observed, last.observed).match);
  assert(verifiedReplay(test('Frisk').observed, last.observed).match);
  assert.deepEqual(await read(first), ['Prankster']);
  assert.deepEqual((await read(last)).sort(), ['Frisk', 'Pickpocket']);

  // A priority that reads HP cannot use the witness's exact health.
  assert.deepEqual((await read(play('Talonflame', 'Gale Wings', 'Tailwind'))).sort(), ['Flame Body', 'Gale Wings']);
};
