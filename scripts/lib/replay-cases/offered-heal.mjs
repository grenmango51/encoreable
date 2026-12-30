import assert from 'node:assert/strict';
import { readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';

export default async ({ played }) => {
  // The simulator modifies the recipient's maximum before asking for
  // a heal. Two rounding choices can agree on the first maximum.
  const read = async (ally, hp) => {
    const target = ally ? { species: 'Moltres-Galar', ability: 'Berserk', moves: ['Nasty Plot'] } :
      { species: 'Venusaur', ability: 'Overgrow', moves: ['Synthesis', 'Growth'] };
    const game = played('gen9doublesou', [
      [{ species: 'Blissey', ability: 'Natural Cure', moves: ['Seismic Toss'], evs: { spe: 252 }, nature: 'Timid' },
        { species: 'Dondozo', ability: 'Unaware', moves: ['Curse'] }],
      [{ ...target, evs: { hp, spd: 4 }, nature: 'Quiet', ivs: { spe: 0 } },
        { species: 'Cresselia', ability: 'Levitate', moves: [ally ? 'Lunar Blessing' : 'Calm Mind'],
          nature: 'Relaxed', ivs: { spe: 0 } }],
    ], ['team 12', 'team 12'], [...ally ? [] : [['move 1 1, move 1', 'move 2, move 1']],
      ['move 1 1, move 1', 'move 1, move 1']], 0);
    const turns = splitTurns(battleLines(game.observed));
    const slots = game.sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: 'p' + (s + 1), name })));
    const { lines } = await readHits({ built: game }, slots, turns, 0, { turn: turns.length, index: 0 });
    return lines.find(l => l.kind === '-heal');
  };
  for (const ally of [true, false]) {
    const rows = [];
    for (const hp of [4, 8, 12, 16]) rows.push(await read(ally, hp));
    for (const { stay, step } of rows) for (const { max, by } of rows) {
      assert.deepEqual([...new Set([stay.steps[step - 1](max)].flat())], [by]);
    }
  }
};
