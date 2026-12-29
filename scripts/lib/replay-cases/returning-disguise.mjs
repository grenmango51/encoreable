import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct } from '../reconstruct.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  // Garchomp and Smeargle have both switched out by the time
  // Zoroark Terastallizes. Only its later entry orders them.
  const tera = played('gen9ou', [
    [{ species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Hyper Voice'], teraType: 'Normal' },
      { species: 'Smeargle', ability: 'Own Tempo', moves: ['Protect'] },
      { species: 'Garchomp', ability: 'Rough Skin', level: 1, moves: ['Protect'] },
      { species: 'Gliscor', ability: 'Poison Heal', moves: ['Protect'] }],
    [{ species: 'Great Tusk', ability: 'Protosynthesis', moves: ['Knock Off', 'Bulk Up'] }],
  ], ['team 3412', 'team 1'], [['switch 4', 'move 2'], ['switch 3', 'move 2'], ['move 1 terastallize', 'move 2'],
    ['switch 4', 'move 1'], ['switch 4', ''], ['move 1', 'move 1']], 0);
  assert(tera.observed.includes('|-terastallize|p1a: Garchomp|Normal'));
  assert(tera.observed.some(l => l.startsWith('|switch|p1a: Smeargle|') && l.includes(', tera:Normal')));

  // Both users have copied Garchomp. When it faints, the first
  // Scizor is a hurt Illusion user. The second is at full HP.
  const hurt = played('gen9nationaldex', [
    [{ species: 'Zorua', ability: 'Illusion', moves: ['Nasty Plot'] },
      { species: 'Zoroark-Hisui', ability: 'Illusion', moves: ['Nasty Plot'] },
      { species: 'Scizor', ability: 'Technician', moves: ['Protect'] },
      { species: 'Garchomp', ability: 'Rough Skin', level: 1, moves: ['Protect'] }],
    [{ species: 'Swinub', ability: 'Oblivious', moves: ['Ice Shard'] }],
  ], ['team 1234', 'team 1'], [['move 1', 'move 1'], ['switch 2', 'move 1'], ['switch 4', 'move 1'],
    ['switch 4', ''], ['switch 3', 'move 1']], 0);
  const copies = hurt.observed.filter(l => l.startsWith('|switch|p1a: Scizor|'));
  assert.equal(copies.length, 2);
  assert(!copies[0].endsWith('|100/100') && copies[1].endsWith('|100/100'));

  for (const game of [tera, hurt]) {
    const packedTeams = game.sets.map(t => Teams.pack(t));
    const { report } = await reconstruct({ ...game, packedTeams, maxVariants: 1, maxBacktracks: 0 });
    assert(report.complete, JSON.stringify(report.diffs[0]));
  }
};
