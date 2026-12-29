import assert from 'node:assert/strict';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  const reserve = { species: 'Glaceon', ability: 'Ice Body', moves: ['Protect'] };
  const recoil = played('gen9ou', [
    [{ species: 'Mew', level: 20, item: 'Life Orb', ability: 'Synchronize', moves: ['Future Sight', 'Calm Mind'] }, reserve],
    [{ species: 'Scizor', ability: 'Technician', moves: ['False Swipe', 'Swords Dance'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2'], ['move 2', 'move 2']], 0);
  const countdown = item => played('gen9nationaldex', [
    [{ species: 'Noivern', ability: 'Infiltrator', moves: ['Roost'] }, reserve],
    [{ species: 'Politoed', ability: 'Drizzle', moves: ['Perish Song', 'Protect'] },
      { species: 'Gorebyss', ability: 'Swift Swim', item, moves: ['Agility'] }],
  ], ['team 12', 'team 12'], [['move 1', 'move 1'], ['move 1', 'move 2'], ['move 1', 'switch 2'], ['move 1', 'move 1']], 0);
  for (const [game, turn] of [[recoil, 3], [countdown('White Herb'), 4]]) {
    const now = game.observed, i = now.findIndex(l => l.startsWith('|faint|'));
    assert(i > 0 && now[i + 1] === '|upkeep');
    const swapped = now.toSpliced(i, 2, now[i + 1], now[i]);
    const observed = swapped.map(l => l.startsWith('|t:|') ? '|t:|1716532450' : l);
    assert(!verifiedReplay(swapped, now).match);
    assert(!verifiedReplay(observed.with(i + 1, '|faint|p2a: Scizor'), now).match);
    assert(!verifiedReplay(observed.toSpliced(i - 1, 1), now).match);
    assert(verifiedReplay(observed, now).match);
    const result = await searchReplay({ ...game, observed, known: [true, true], maxTrials: 1 });
    assert(result.built.report.complete);
    assert.equal(result.built.report.reorderedSlots, turn);
  }
  // With no further callbacks the old order is still possible today.
  const same = countdown('');
  assert.equal(same.observed.at(-2), '|upkeep');
  const unchanged = await searchReplay({ ...same, known: [true, true], maxTrials: 1 });
  assert(unchanged.built.report.complete);
  assert.equal(unchanged.built.report.reorderedSlots, undefined);
};
