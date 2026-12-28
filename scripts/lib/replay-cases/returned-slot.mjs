import assert from 'node:assert/strict';
import { searchReadings } from '../inference/infer.mjs';

export default async ({ played, readOff }) => {
  const game = played('gen9nationaldex', [
    [{ species: 'Smeargle', ability: 'Own Tempo', moves: ['Spikes', 'Sticky Web', 'Stealth Rock', 'Taunt'] },
      { species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Nasty Plot'] }],
    [{ species: 'Magikarp', ability: 'Swift Swim', moves: ['Tackle', 'Splash'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2'], ['move 3', 'move 2'],
    ['switch 2', 'move 2'], ['move 1', 'move 2'], ['switch 2', 'move 2'], ['move 4', 'move 2']], 0);
  const sets = readOff(game);
  sets[1] = game.sets[1];
  // The guess assigns the last move to the only one with room.
  assert(!sets[0][0].moves.includes('Taunt'));
  assert(sets[0][1].moves.includes('Taunt'));
  const { built } = await searchReadings({ ...game, sets, known: [false, true], maxTrials: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
