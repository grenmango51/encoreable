import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // The added move fits the knockout on turn three. On turn one
  // its targets push the priority move from choice four to seven.
  const game = played('gen9doublesou', [
    [{ species: 'Lilligant-Hisui', ability: 'Hustle', moves: ['After You', 'Vacuum Wave', 'Absorb'], nature: 'Jolly', evs: { spe: 196 } },
      { species: 'Ursaluna', ability: 'Guts', moves: ['Swords Dance'] },
      { species: 'Torkoal', ability: 'Drought', moves: ['Iron Defense'] }],
    [{ species: 'Whimsicott', ability: 'Prankster', moves: ['Tailwind', 'Taunt', 'Moonblast'], item: 'Life Orb', nature: 'Modest', evs: { spe: 220, spa: 252 } },
      { species: 'Incineroar', ability: 'Intimidate', moves: ['Fake Out', 'Swords Dance'], nature: 'Brave', ivs: { spe: 0 } }],
  ], ['team 123', 'team 12'], [
    ['move 2 1, move 1', 'move 1, move 1 1'],
    ['move 1 -2, move 1', 'move 2 1, move 2'],
    ['move 3 1, switch 3', 'move 3 1, move 2'],
  ], 0);
  const play = (sets, prior) => reconstruct({ ...game, packedTeams: sets.map(t => Teams.pack(t)),
    guessed: ['p1', 'p2'], pins: prior?.pins, layouts: prior?.layouts,
    stopAtMismatch: true, maxBacktracks: 0, maxDieBacktracks: 0, maxVariants: 4, maxProbes: 96, fixedReadings: true });
  const short = structuredClone(game.sets);
  short[0][0].moves.pop();
  const first = await play(short);
  assert.equal(first.report.diffs[0].turn, 3);
  assert.equal(first.layouts[1], 6);
  const retry = await play(game.sets, first);
  assert(retry.report.complete, JSON.stringify(retry.report.diffs[0]));
  assert.equal(retry.layouts[1], 9);
};
