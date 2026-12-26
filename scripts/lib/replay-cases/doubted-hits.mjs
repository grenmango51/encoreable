import assert from 'node:assert/strict';
import { searchReadings } from '../inference/infer.mjs';

export default async ({ played, readOff }) => {
  // The first Skeledirge was Zoroark, and only the numbers say so: its Shadow Balls take more than
  // the same ones later. Each could be Skeledirge's own, but no spreads fit both.
  const game = played('gen9ou', [
    [{ species: 'Snorlax', ability: 'Thick Fat', nature: 'Careful', evs: { hp: 252, spd: 252 }, moves: ['Curse', 'Amnesia'] },
      { species: 'Ting-Lu', ability: 'Vessel of Ruin', nature: 'Impish', evs: { hp: 252, def: 252 }, moves: ['Stealth Rock'] }],
    [{ species: 'Zoroark-Hisui', ability: 'Illusion', evs: { spa: 252, spe: 252 }, moves: ['Shadow Ball'] },
      { species: 'Corviknight', ability: 'Pressure', evs: { hp: 252 }, moves: ['Roost'] },
      { species: 'Skeledirge', ability: 'Unaware', nature: 'Careful', evs: { hp: 252, spd: 252 }, moves: ['Shadow Ball'] }],
  ], ['team 21', 'team 123'], [['move 1', 'move 1'], ['move 1', 'move 1'], ['move 1', 'switch 2'], ['move 1', 'switch 3'], ['move 1', 'move 1'], ['move 1', 'move 1']], 0);
  const { built, work } = await searchReadings({ ...game, sets: readOff(game), known: [false, false] });
  assert(built.report.complete && work.rebuilds <= 700, `${JSON.stringify(built.report.diffs[0])} ${work.rebuilds}`);
};
