import assert from 'node:assert/strict';
import { unshownBy } from '../inference/replay-search.mjs';
import { readHits, transferSteps } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  // The target has already lost one stage when the move reads its
  // Attack. By the time the heal prints, it has lost another.
  const read = async (atk, change = false) => {
    const game = played('gen9doublesou', [
      [{ species: 'Sinistcha', ability: 'Hospitality', moves: ['Strength Sap'], evs: { hp: 248, spd: 112, spa: 144 } },
        { species: 'Landorus-Therian', ability: 'Intimidate', moves: ['Protect'] }],
      [{ species: 'Gengar', ability: 'Cursed Body', moves: ['Shadow Ball'], evs: { atk, spe: 252, hp: 4 } },
        change ? { species: 'Araquanid', ability: 'Water Bubble', moves: ['Power Split'] } :
          { species: 'Rillaboom', ability: 'Grassy Surge', moves: ['Swords Dance'] }],
    ], ['team 12', 'team 12'], [['move 1 1, move 1', change ? 'move 1 1, move 1 -1' : 'move 1 1, move 1']], 0);
    const { built } = await searchReplay({ ...game, known: [true, true], maxTrials: 6 });
    assert(built.report.complete);
    const slots = game.sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: 'p' + (s + 1), name })));
    const turns = splitTurns(battleLines(game.observed));
    const history = await readHits({ built }, slots, turns, 0, { turn: 1, index: turns[1].length - 1 });
    const { hits, chains } = history;
    const heal = hits.find(h => h.gained && h.raises?.stat === 'atk');
    assert(chains.some(c => c.items.some(i => i.key === heal.key)));
    // A stat read can supply a recovery. Treating it as a hit
    // would count a mismatch even at the real maximum.
    const steps = transferSteps(history, turns);
    const wrong = unshownBy(game.formatid, game.sets[0][0], new Map(), slots[0], turns, { steps });
    assert.equal(wrong(heal.max), 0);
    return heal;
  };
  const first = await read(252), other = await read(4);
  // A later move rewriting the stat must not change its earlier input.
  const changed = await read(252, true);
  assert.equal(changed.top, first.top);
  assert.equal(changed.raises.value, first.raises.value);
  assert.notEqual(first.top, other.top);
  assert.deepEqual(first.exact.amounts(1, [other.raises.value]).flat(), [other.top]);
  const [low, high] = first.exact.room(first.max);
  assert(low <= first.top && first.top <= high && other.top < low);
};
