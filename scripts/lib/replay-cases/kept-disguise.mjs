import assert from 'node:assert/strict';
import { searchReadings } from '../inference/infer.mjs';

export default async ({ played, readOff }) => {
  // The lead switched out at once. Its disguise is needed to explain
  // the missing ability line, then a later entrance needs another item.
  const game = played('gen9ou', [
    [{ species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Shadow Ball'] },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Protect'] },
      { species: 'Ting-Lu', ability: 'Vessel of Ruin', item: 'Heavy-Duty Boots', moves: ['Protect'] },
      { species: 'Great Tusk', ability: 'Protosynthesis', moves: ['Protect'] }],
    [{ species: 'Clefable', ability: 'Magic Guard', moves: ['Stealth Rock', 'Protect'] }],
  ], ['team 1234', 'team 1'], [['switch 2', 'move 1'], ['switch 3', 'move 2']], 0);
  const sets = readOff(game);
  sets[0].find(x => x.species === 'Ting-Lu').item = 'Leftovers';
  const { built } = await searchReadings({ ...game, sets, known: [false, false] });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
