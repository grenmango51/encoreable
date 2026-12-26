import assert from 'node:assert/strict';
import { opensMoveAct } from '../reconstruct.mjs';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Vaporeon', ability: 'Water Absorb', moves: ['Wish'], evs: { spa: 252 } }],
    [{ species: 'Aegislash', ability: 'Stance Change', moves: ['Swords Dance', 'Shadow Claw'], evs: { atk: 252, spe: 40 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 2']], 0);
  const actions = game.observed.filter(l => /^\|(move|-formechange)\|/.test(l));
  assert(actions[0].startsWith('|move|p1a: '));
  const change = actions.find(l => l.startsWith('|-formechange|'));
  assert(change === actions[2] && opensMoveAct(change));
  const entry = played('gen9nationaldex', [
    [{ species: 'Wishiwashi', ability: 'Schooling', moves: ['Protect'] }],
    [{ species: 'Vaporeon', ability: 'Water Absorb', moves: ['Wish'] }],
  ], ['team 1', 'team 1'], [], 0).observed.find(l => l.startsWith('|-formechange|'));
  assert(entry && !opensMoveAct(entry));
  const sets = readOff(game);
  for (const [s, team] of sets.entries()) {
    const { evs, nature, ability } = game.sets[s][0];
    Object.assign(team[0], { evs, nature, ability });
  }
  sets[1][0].evs = { atk: 252 };
  const { built } = await searchReplay({ ...game, sets, known: [false, false], maxTrials: 30 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
