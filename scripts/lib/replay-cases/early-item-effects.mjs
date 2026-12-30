import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played }) => {
  const dated = game => game.observed.map(line => line.startsWith('|t:|') ? '|t:|1727104508' : line);
  const berry = dated(played('gen9nationaldex', [
    [{ species: 'Landorus-Therian', ability: 'Intimidate', moves: ['Protect', 'Earthquake'], evs: { def: 252 } }],
    [{ species: 'Dedenne', ability: 'Cheek Pouch', item: 'Shuca Berry', moves: ['Substitute', 'Charge'],
      nature: 'Timid', evs: { spe: 252, hp: 248 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2'], ['move 2', 'move 2']], 0));
  const heal = berry.findIndex(l => l.endsWith('|[from] ability: Cheek Pouch|[of] p1a: Landorus'));
  assert(heal > 0);
  const old = berry.with(heal, berry[heal].split('|[of]')[0]);
  assert.deepEqual(inTodaysLines(old), berry);
  assert.deepEqual(inTodaysLines(berry), berry);
  const unpaired = old.toSpliced(heal + 1, 1);
  assert.deepEqual(inTodaysLines(unpaired), unpaired);

  // The item that clears the entry drop acts before the opponent
  // announces its Mega Evolution, including the change of details.
  const entrance = dated(played('gen9nationaldex', [
    [{ species: 'Galvantula', ability: 'Compound Eyes', moves: ['Sticky Web'] },
     { species: 'Gardevoir', ability: 'Trace', item: 'Gardevoirite', moves: ['Hyper Voice'] }],
    [{ species: 'Pawmot', ability: 'Volt Absorb', moves: ['Protect'] },
     { species: 'Chandelure', ability: 'Flash Fire', item: 'White Herb', moves: ['Shadow Ball'] }],
  ], ['team 12', 'team 12'], [['move 1', 'move 1'], ['switch 2', 'move 1'], ['move 1 mega', 'switch 2']], 0));
  const item = entrance.findIndex(l => l.endsWith('|White Herb'));
  assert(item > 0 && entrance[item + 2].startsWith('|detailschange|'));
  assert.deepEqual(inTodaysLines(entrance), entrance);
};
