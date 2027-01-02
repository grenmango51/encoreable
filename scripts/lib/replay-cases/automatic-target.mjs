import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { reconstruct, verifiedReplay } from '../reconstruct.mjs';
import { replayControlled } from '../rng-control.mjs';
import { truncateAtTurn } from '../truncate.mjs';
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
    const { report, inputLog } = await reconstruct({ ...game, packedTeams: game.sets.map(t => Teams.pack(t)) });
    assert(report.complete, JSON.stringify(report.diffs));
    assert(verifiedReplay(game.observed, (await playInput(inputLog)).channels[0]).match);
    // The branch can stop before the automatic choice or carry it into
    // a later turn. The replay page's serialized choices must play too.
    const replay = await replayControlled(inputLog.join('\n'));
    const again = await replayControlled(replay.inputLog);
    assert.deepEqual(replay.errors, []);
    assert.deepEqual(again.errors, []);
    assert.equal(again.inputLog, replay.inputLog);
    assert(verifiedReplay(game.observed, (await playInput(again.inputLog.split('\n'))).channels[0]).match);
    for (const turn of [2, 3]) {
      const cut = await truncateAtTurn(inputLog, turn);
      assert.equal(cut.turn, turn);
      assert.deepEqual(cut.errors, []);
      const resumed = await replayControlled(cut.inputLog);
      assert.deepEqual(resumed.errors, []);
      assert.equal(resumed.turns, turn);
    }
    if (choice !== 'default') {
      // A replacement on the same request supersedes the earlier default.
      const revised = replay.inputLog.replace('>p1 pass, move', '>p1 default\n>p1 undo\n>p1 pass, move');
      assert.notEqual(revised, replay.inputLog);
      const changed = await replayControlled(revised);
      assert.deepEqual(changed.errors, []);
      assert.equal(changed.inputLog, replay.inputLog);
    }
  }
  // A move that an Encore puts in place of another was not its user's choice, which waits for its own priority.
  const forced = played('gen9doublesou', [
    [{ species: 'Gardevoir', ability: 'Synchronize', moves: ['Memento'] },
      { species: 'Farigiraf', ability: 'Armor Tail', moves: ['Helping Hand', 'Calm Mind'] }],
    [{ species: 'Whimsicott', ability: 'Infiltrator', moves: ['Cotton Guard', 'Encore'] },
      { species: 'Slowbro', ability: 'Regenerator', moves: ['Slack Off'] }],
  ], ['team 12', 'team 12'], [['move 1 +1, move 1 -1', 'move 1, move 1'], ['pass, move 2', 'move 2 +2, move 1']], 0);
  const at = forced.observed.indexOf('|-start|p1b: Farigiraf|Encore');
  assert(at > 0 && forced.observed[at + 1] === '|move|p1b: Farigiraf|Helping Hand|null|[notarget]', forced.observed.join('\n'));
  const encored = await reconstruct({ ...forced, packedTeams: forced.sets.map(t => Teams.pack(t)) });
  assert(encored.report.complete, JSON.stringify(encored.report.diffs));
  // A called attack can leave its target on the forced action of
  // the next turn. Showdown rejects that target on replay.
  const game = played('gen9doublesou', [
    [{ species: 'Dragonite', ability: 'Inner Focus', moves: ['Metronome'], nature: 'Jolly', evs: { spe: 252 } },
      { species: 'Garchomp', ability: 'Rough Skin', moves: ['Swords Dance'] }],
    [{ species: 'Slowbro', ability: 'Regenerator', moves: ['Calm Mind'] },
      { species: 'Torkoal', ability: 'White Smoke', moves: ['Iron Defense'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['move 1, move 1', 'move 1, move 1']], 0, '29,2,3,4');
  assert(game.observed.includes('|cant|p1a: Dragonite|recharge'));
  const { report, inputLog } = await reconstruct({ ...game, packedTeams: game.sets.map(t => Teams.pack(t)) });
  assert(report.complete, JSON.stringify(report.diffs));
  const fresh = await playInput(inputLog);
  assert.deepEqual(fresh.errors, []);
  assert(verifiedReplay(game.observed, fresh.channels[0]).match);
};
