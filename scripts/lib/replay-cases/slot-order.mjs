import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  for (const move of ['Protect', 'Rain Dance']) {
    const { observed } = played('gen3ou', [
      [{ species: 'Jolteon', ability: 'Volt Absorb', moves: ['Toxic', 'Wish', move] }],
      [{ species: 'Vaporeon', ability: 'Water Absorb', moves: ['Toxic', 'Wish', 'Protect'] }],
    ], ['move 1', 'move 1'], [['move 2', 'move 2'], ['move 3', 'move 3']], 0);
    const at = observed.findIndex(l => l.includes('|[wisher] '));
    assert(at > 0 && observed[at + 1].includes('|[wisher] '));
    const reversed = observed.toSpliced(at, 2, observed[at + 1], observed[at]);
    const old = lines => ['|t:|1703662927', ...lines];
    assert.deepEqual(inTodaysLines(observed), observed);
    assert.deepEqual(inTodaysLines(reversed), reversed);
    const alone = old(reversed.slice(0, at + 3));
    assert.deepEqual(inTodaysLines(alone), alone);
    assert.deepEqual(inTodaysLines(old(reversed)), old(observed));
  }

  // No later pair of residuals gives the recipients' order. Gen 9 had the same.
  for (const [formatid, lead, choices, both] of [
    ['gen3ou', ['move 1', 'move 1'], [['move 2', 'move 2'], ['move 3', 'move 3']], 3],
    ['gen9ou', ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2'], ['move 3', 'move 3']]],
    ['gen9doublesou', ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['move 2, move 3', 'move 3, move 2'], ['move 3, move 3', 'move 3, move 3']]],
  ]) {
    const mon = (species, spe) => ({ species, ability: species === 'Jirachi' ? 'Serene Grace' : 'Unaware', moves: ['Substitute', 'Wish', 'Protect'], evs: { hp: 252, spe } });
    const teams = formatid === 'gen3ou' ? [[mon('Jirachi', 0)], [mon('Jirachi', 252)]] : [[mon('Jirachi', 0), mon('Clefable', 0)], [mon('Clefable', 252), mon('Jirachi', 252)]];
    const game = played(formatid, teams, lead, choices, 0);
    const now = game.observed, at = now.findIndex(l => l.includes('|[wisher] '));
    assert(at > 0 && now[at + 1].includes('|[wisher] '));
    const reversed = now.toSpliced(at, 2, now[at + 1], now[at]);
    const observed = reversed.map(l => l.startsWith('|t:|') ? '|t:|1703662927' : l);
    assert(!verifiedReplay(reversed, now).match);
    assert(verifiedReplay(observed, now).match);
    assert(!verifiedReplay(observed, now.with(at, now[at].replace('100/', '99/'))).match);
    const result = await searchReplay({ ...game, observed, known: [true, true] });
    assert(result.built.report.complete);
    assert(!both || result.built.report.reorderedSlots === both);
  }
};
