import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { trainingFor } from '../replay-teams.mjs';
import { fitHits, readHits } from '../inference/hit-fit.mjs';
import { battleLines } from '../protocol.mjs';
import { splitTurns } from '../reconstruct.mjs';

const { Battle } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played, searchReplay }) => {
  // The first field sort has Incineroar between the Primarina, but
  // all three are at full HP. Other effects name both holders
  // later. Only the next turn shows who moves first.
  const quiet = spe => played('gen9doublesou', [
    [{ species: 'Primarina', ability: 'Torrent', item: 'Black Sludge', evs: { hp: 4, spe }, moves: ['Protect', 'Calm Mind'] },
      { species: 'Incineroar', ability: 'Blaze', item: 'Toxic Orb', evs: { spe: 4 }, moves: ['Roar'] }],
    [{ species: 'Primarina', ability: 'Torrent', evs: { spe: 8 }, moves: ['Calm Mind'] },
      { species: 'Rillaboom', ability: 'Grassy Surge', moves: ['Swords Dance'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1 1', 'move 1, move 1'], ['move 2, move 1 1', 'move 1, move 1']], 0);
  // The counters in the second game have no [from] tag. Each
  // callback visibly acts on its own holder, in Speed order.
  const counted = spe => played('gen9doublesou', [
    [{ species: 'Lucario', ability: 'Inner Focus', evs: { def: 4, spe }, moves: ['Protect', 'Swords Dance'] },
      { species: 'Incineroar', ability: 'Blaze', evs: { spe: 4 }, moves: ['Roar'] }],
    [{ species: 'Kommo-o', ability: 'Soundproof', evs: { spe: 48 }, moves: ['Iron Defense'] },
      { species: 'Politoed', ability: 'Water Absorb', evs: { spe: 4 }, moves: ['Perish Song', 'Protect'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1 1', 'move 1, move 1'], ['move 2, move 1 1', 'move 1, move 2']], 0);
  for (const play of [quiet, counted]) await verify(play, searchReplay, play === counted);
};

async function verify(play, searchReplay, visible) {
  const trial = play(0), shown = play(12);
  const [was, turns] = [trial, shown].map(game => splitTurns(battleLines(game.observed)));
  assert.deepEqual(was[1], turns[1]);
  const index = turns[2].findIndex((line, i) => line !== was[2][i]);
  const diff = { turn: 2, index, expected: turns[2][index], actual: was[2][index] };
  assert.notEqual(diff.expected, diff.actual);
  const slots = trial.sets.flatMap((team, s) => team.map(({ name }, i) => ({ s, i, side: 'p' + (s + 1), name })));
  const { paces, hits } = await readHits({ built: trial }, slots, turns, 0, diff);
  assert.deepEqual(paces.filter(p => p.asked).map(p => [p.fast.slot, p.slow.slot]), [[slots[0], slots[2]]]);
  assert(!paces.some(({ fast, slow }) => fast.slot === slots[1] && slow.slot === slots[0]));
  if (visible) {
    for (const [a, b] of [[0, 3], [3, 1]]) assert(paces.some(({ fast, slow }) => fast.slot === slots[a] && slow.slot === slots[b]));
  }
  const { sets, formatid } = trial, model = new Battle({ formatid });
  try {
    for (const [set] of sets) set.level = 100;
    const fit = fitHits(model, hits, sets, { training: trainingFor(formatid), fixed: () => true, only: slots[0], paces, steps: 600 });
    assert.equal(fit.unpaced, 0);
    for (const { slot, patch } of fit) Object.assign(sets[slot.s][slot.i], patch);
  } finally { model.destroy(); }
  const { built } = await searchReplay({ ...shown, sets, known: [true, true], maxTrials: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs));
}
