import assert from 'node:assert/strict';
import { unmaskIllusion } from '../protocol.mjs';
import { partyMatchesDisguises } from '../reconstruct.mjs';
import { searchReadings } from '../inference/infer.mjs';

export default async ({ played, readOff }) => {
  const game = played('gen9ou', [
    [{ species: 'Mew', ability: 'Synchronize', moves: ['Protect', 'Substitute', 'Rest'] },
      { species: 'Zoroark-Hisui', ability: 'Illusion', item: 'Heavy-Duty Boots', moves: ['Nasty Plot', 'Hyper Voice'] },
      { species: 'Zorua-Hisui', ability: 'Illusion', moves: ['Protect'] },
      { species: 'Hoopa-Unbound', ability: 'Magician', moves: ['Nasty Plot'] }],
    [{ species: 'Palossand', ability: 'Water Compaction', moves: ['Stealth Rock'] }],
  ], ['team 1234', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 1'], ['move 3', 'move 1'],
    ['switch 2', 'move 1'], ['move 1', 'move 1'], ['move 2', 'move 1']], 0);
  const sets = readOff(game);
  sets[1] = game.sets[1];
  sets[0][1].item = 'Choice Specs';
  // The earlier three moves could fill the slots of both Illusion users.
  // Only one can also cover both moves of the last stay.
  assert(sets[0][1].moves.includes('Hyper Voice'));
  assert(sets[0][1].moves.includes('Nasty Plot'));
  assert(!sets[0][1].boxes.shownMoves.includes('Hyper Voice'));
  const sheet = { leads: 1, members: sets[0].map(({ name, ability, moves }) => ({
    name, illusion: ability === 'Illusion', moves: new Set(moves.map(m => m.toLowerCase().replaceAll(' ', ''))),
  })) };
  const seen = unmaskIllusion(game.observed, { p1: sheet }).lines;
  const fits = order => partyMatchesDisguises(order, seen, game.observed, 'p1', sheet);
  const names = sheet.members.map(m => m.name);
  assert(fits(names));
  assert(!fits([names[0], names[1], names[3], names[2]]));
  const { built } = await searchReadings({ ...game, sets, known: [false, true], maxTrials: 5 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
