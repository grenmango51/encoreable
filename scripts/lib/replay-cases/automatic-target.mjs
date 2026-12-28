import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct, verifiedReplay } from '../reconstruct.mjs';
import { playInput } from '../replay-grade.mjs';

const { Teams } = createRequire(import.meta.url)('pokemon-showdown');

export default async ({ played }) => {
  for (const choice of ['default', 'pass, move 1 -1']) {
    const game = played('gen9doublesou', [
      [{ species: 'Gardevoir', ability: 'Synchronize', moves: ['Memento'] },
        { species: 'Farigiraf', ability: 'Armor Tail', moves: ['Helping Hand'] }],
      [{ species: 'Slowking', ability: 'Oblivious', moves: ['Slack Off'] },
        { species: 'Slowbro', ability: 'Regenerator', moves: ['Slack Off'] }],
    ], ['team 12', 'team 12'], [['move 1 +1, move 1 -1', 'move 1, move 1'], [choice, 'move 1, move 1']], 0);
    const target = choice === 'default' ? 'null' : 'p1: Gardevoir';
    assert(game.observed.includes(`|move|p1b: Farigiraf|Helping Hand|${target}|[notarget]`));
    const { report, inputLog } = await reconstruct({ ...game, packedTeams: game.sets.map(t => Teams.pack(t)), maxBacktracks: 0 });
    assert(report.complete, JSON.stringify(report.diffs));
    assert(verifiedReplay(game.observed, (await playInput(inputLog)).channels[0]).match);
  }
  // A called attack can leave its target on the forced action of
  // the next turn. Showdown rejects that target on replay.
  const game = played('gen9doublesou', [
    [{ species: 'Dragonite', ability: 'Inner Focus', moves: ['Metronome'], nature: 'Jolly', evs: { spe: 252 } },
      { species: 'Garchomp', ability: 'Rough Skin', moves: ['Swords Dance'] }],
    [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] },
      { species: 'Torkoal', ability: 'White Smoke', moves: ['Iron Defense'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['move 1, move 1', 'move 1, move 1']], 0, '29,2,3,4');
  assert(game.observed.includes('|cant|p1a: Dragonite|recharge'));
  const { report, inputLog } = await reconstruct({ ...game, packedTeams: game.sets.map(t => Teams.pack(t)), maxBacktracks: 0 });
  assert(report.complete, JSON.stringify(report.diffs));
  const fresh = await playInput(inputLog);
  assert.deepEqual(fresh.errors, []);
  assert(verifiedReplay(game.observed, fresh.channels[0]).match);
};
