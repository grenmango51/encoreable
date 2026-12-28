import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fitHits, readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { reconstruct, splitTurns } from '../reconstruct.mjs';
import { trainingFor } from '../replay-teams.mjs';

const { Battle, Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Neither knockout shows the damage it took. Both recoils have to
  // fit the same user, with different targets supplying the amounts.
  const play = hp => played('gen9championsnationaldex', [
    [{ species: 'Talonflame', ability: 'Gale Wings', moves: ['Brave Bird'], evs: { hp: 12, atk: 32 } }],
    [{ species: 'Snom', ability: 'Ice Scales', moves: ['Struggle Bug'], evs: { hp: 16, atk: 1 } },
      { species: 'Weedle', ability: 'Shield Dust', moves: ['Poison Sting'], evs: { hp, atk: 1 } }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['', 'switch 2'], ['move 1', 'move 1']], 0);
  await replayPair(play(0), play(32));

  // If the second loss knocked the user out only in the trial, the
  // amount printed there was clipped. The knockout still links their HP.
  const clipped = hp => played('gen9championsnationaldex', [
    [{ species: 'Fletchling', item: 'Choice Band', ability: 'Gale Wings', nature: 'Adamant', moves: ['Brave Bird'], evs: { atk: 32, spe: 32 } }],
    [{ species: 'Heracross', ability: 'Guts', moves: ['Swords Dance'], evs: { hp: 32 } },
      { species: 'Virizion', ability: 'Justified', moves: ['Swords Dance'], evs: { hp, atk: 1 } }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['', 'switch 2'], ['move 1', 'move 1']], 0);
  const trial = clipped(32);
  assert(trial.observed.some(line => line.includes('0 fnt|[from] Recoil')));
  await replayPair(trial, clipped(0));
};

async function replayPair(before, after) {
  const { formatid, sets } = before;
  const [was, turns] = [before, after].map(game => splitTurns(battleLines(game.observed)));
  const index = turns[2].findLastIndex(line => line.includes('[from] Recoil'));
  const diff = { turn: 2, index, expected: turns[2][index], actual: was[2][index] };
  assert.notEqual(diff.expected, diff.actual);
  const slots = sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: 'p' + (s + 1), name })));
  const { hits, chains } = await readHits({ built: before }, slots, turns, 0, diff);
  const model = new Battle({ formatid }), jointHP = [];
  try {
    for (const set of sets.flat()) set.level = 100;
    fitHits(model, hits, sets, { training: trainingFor(formatid), health: true, fixed: () => true, chains, jointHP, steps: 0 });
  } finally { model.destroy(); }
  for (const group of jointHP) {
    assert.equal(group.length, 3);
    for (const [slot, hp] of group) sets[slot.s][slot.i].evs.hp = hp;
    const built = await reconstruct({ ...after, packedTeams: sets.map(team => Teams.pack(team)) });
    if (built.report.complete) return;
  }
  assert.fail('No joint HP assignment replayed both recoils');
}
