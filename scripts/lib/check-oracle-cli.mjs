import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock, test } from 'node:test';

import * as oracle from './false-oracle.mjs';
import * as fuzz from './fuzz.mjs';
import * as inference from './inference/infer.mjs';
import { freshKnowledge } from './inference/knowledge.mjs';
import { simulatorAuditIdentity } from './oracle-choices.mjs';
import { battleLines } from './protocol.mjs';
import * as rebuild from './reconstruct.mjs';

const require = createRequire(import.meta.url);
const simulator = require.resolve('pokemon-showdown');
const { Battle, BattleStream, Side, Teams } = require(simulator);
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');
const formatid = 'gen9championsvgc2026regmd';
const games = {
  inputLog: [
    `>start ${JSON.stringify({ formatid, seed: '1,2,3,4' })}`,
    ...[['Pikachu', 'Raichu'], ['Magikarp', 'Eevee']].map((roster, i) => {
      const team = Teams.pack(roster.map(species => ({ species, gender: 'M', nature: 'Serious', moves: ['Splash'] })));
      return `>player p${i + 1} ${JSON.stringify({ name: `Player ${i + 1}`, team })}`;
    }),
    '>p1 team 12', '>p2 team 12',
  ],
  choices: ['p1', 'p2'].map(side => ({ turn: 0, round: 0, side, raw: 'team 12' })),
  ch1: [],
};
simulatorAuditIdentity();
const stream = new BattleStream({ keepAlive: true });
try {
  await stream.write(games.inputLog.join('\n'));
  games.ch1 = extractChannelMessages(stream.battle.log.join('\n'), [1])[1];
} finally {
  stream.destroy();
}

let playFuzz = async () => games;
let reconstructRecorded;
let fixtureRows = () => [];

// Test CLI reporting with a small deterministic replay and stubs for all inference and rebuild work.
mock.module(import.meta.resolve('./fuzz.mjs'), { namedExports: {
  ...fuzz, fuzzTeams: () => ({ teams: [] }), fuzzRecipe: () => ({}), playFuzz: () => playFuzz(),
} });
mock.module(import.meta.resolve('./inference/infer.mjs'), { namedExports: {
  ...inference,
  inferSpreads: async ({ sets }) => ({
    knowledge: new Map(sets[1].map((set, i) => [`p2:${i}`, freshKnowledge({ ...set, evs: { hp: 32 } }, true)])),
    complete: true, joints: [], work: { events: 0 },
  }),
} });
mock.module(import.meta.resolve('./reconstruct.mjs'), { namedExports: {
  ...rebuild, reconstructRecorded: () => reconstructRecorded(),
} });
mock.module(import.meta.resolve('./false-oracle.mjs'), { namedExports: {
  ...oracle, async *oracleCases() { yield* fixtureRows(); },
} });

let invocation = 0;
async function runCli(args, verifyOracle = '1') {
  const { argv, exitCode } = process;
  const flags = ['ENCOREABLE_VERIFY_ORACLE', 'ENCOREABLE_VERIFY_CHOICES'];
  const saved = flags.map(flag => process.env[flag]);
  const stdout = [];
  const stderr = [];
  const log = mock.method(console, 'log', line => stdout.push(line));
  const error = mock.method(console, 'error', line => stderr.push(line));
  process.argv = [process.execPath, 'local-false.mjs', ...args];
  process.exitCode = undefined;
  process.env.ENCOREABLE_VERIFY_ORACLE = verifyOracle;
  process.env.ENCOREABLE_VERIFY_CHOICES = '0';
  try {
    await import(`../local-false.mjs?check=${invocation++}`);
    return { status: process.exitCode ?? 0, stdout: stdout.join('\n'), stderr: stderr.join('\n') };
  } finally {
    log.mock.restore();
    error.mock.restore();
    process.argv = argv;
    process.exitCode = exitCode;
    for (const [i, flag] of flags.entries()) {
      if (saved[i] === undefined) delete process.env[flag];
      else process.env[flag] = saved[i];
    }
  }
}

function scratch(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'encoreable-oracle-cli-'));
  const helper = join(dir, 'helper.json');
  fs.writeFileSync(helper, '{}');
  t.after(() => {
    delete require.cache[helper];
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, helper };
}

test('a late rebuild load invalidates exclusion and stops sampling on the changed fingerprint', async t => {
  const { dir, helper } = scratch(t);
  const out = join(dir, 'samples.jsonl');
  let rebuilds = 0;
  reconstructRecorded = async () => {
    await Promise.resolve();
    if (++rebuilds === 2) require.cache[simulator].require(helper);
    return { inputLog: null, attempts: 1, stop: 'fixture rebuild miss' };
  };
  const { setPlayer } = Battle.prototype;
  t.mock.method(Battle.prototype, 'setPlayer', function (side, options) {
    const result = setPlayer.call(this, side, options);
    if (side === 'p2' && Teams.unpack(options.team)[0].evs?.hp === 32) this.add('-message', 'Changed candidate');
    return result;
  });
  const run = await runCli(['--joint-samples', '0:3', '--only', 'fuzz:101', '--views', 'p2@p1', '--out', out]);
  assert.equal(run.status, 1, run.stderr);
  assert.ok(run.stderr.includes(`Unexpected late simulator module load: ${helper}`));
  const rows = fs.readFileSync(out, 'utf8').trimEnd().split('\n').map(JSON.parse);
  assert.equal(rebuilds, 2);
  assert.deepEqual(rows.map(row => [row.verdict, row.lateLoads]), [['excluded', 0], ['unresolved', 1]]);
  assert.notEqual(rows[1].simulatorFingerprint, rows[0].simulatorFingerprint);
  assert.equal(rows[1].previewMode, 'full-after-late-load');
  assert.equal(rows[1].parityVerification, undefined);
  assert.deepEqual(rows[1].lateModules, [helper]);
  assert.deepEqual(rows[1].reasons, ['late load']);
});

test('a late load alongside an unsupported fixture draw exits 1 and preserves the failure', async t => {
  const { dir, helper } = scratch(t);
  const out = join(dir, 'fixture.json');
  const { setPlayer } = Battle.prototype;
  t.mock.method(Battle.prototype, 'setPlayer', function (side, options) {
    if (side === 'p1') {
      require(helper);
      this.random(2 ** 33);
    }
    return setPlayer.call(this, side, options);
  });
  fixtureRows = function* () {
    const trial = oracle.replayOracle(games.inputLog, [], battleLines(games.ch1), 1);
    const planted = { ...trial, oracle: trial.verdict, kept: true };
    const exclusions = [];
    yield {
      id: 'late-review', played: [planted], exclusions, complete: true, lateLoads: trial.lateLoads, inferenceCpuMs: 0,
      ...oracle.fixtureRegressions({ planted, exclusions }),
    };
  };
  t.after(() => { fixtureRows = () => []; });
  const failed = await runCli(['--oracle', '--only', 'late-review', '--out', out]);
  assert.equal(failed.status, 1, failed.stderr);
  assert.ok(failed.stderr.includes(`Unexpected late simulator module load: ${helper}`));
  assert.match(failed.stderr, /expected the planted team to replay/);
  const [row] = JSON.parse(fs.readFileSync(out, 'utf8')).cases;
  assert.equal(row.lateLoads, 1);
  assert.deepEqual(row.played[0].reasons, ['late load', 'unsupported draw']);
});

test('resuming a pre-revision fuzz run replays setup under the late-load watcher', async t => {
  const { dir, helper } = scratch(t);
  const out = join(dir, 'fuzz.json');
  const view = 'both@spectator';
  fs.writeFileSync(out, JSON.stringify({
    oracleFuzz: { range: '101-101', cap: 1, views: [view], shard: '0/1', verifyOracle: true },
    cases: [{ id: 'fuzz:101', number: 101, seconds: 0, outcome: 'clean', byView: { [view]: { counts: {}, findings: [] } } }],
  }));
  let generations = 0;
  playFuzz = async () => {
    generations++;
    await Promise.resolve();
    require(helper);
    return games;
  };
  t.after(() => { playFuzz = async () => games; });
  const args = ['--oracle', '--fuzz', '101-101', '--views', view, '--resume', '--out', out];
  assert.equal((await runCli(args)).status, 1);
  const report = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.ok(report.fuzzAuditRevision > 0);
  assert.equal(report.cases[0].outcome, 'unresolved');
  assert.equal(report.cases[0].lateLoads, 1);
  delete require.cache[helper];
  assert.equal((await runCli(args)).status, 1);
  assert.equal(generations, 2);
});

for (const [phase, failAt] of [['initial reproduction', 1], ['view setup', 2]]) {
  test(`fuzz exits 1 when ${phase} loads a module and rejects a recorded choice`, async t => {
    const { dir, helper } = scratch(t);
    const out = join(dir, 'fuzz.json');
    const { choose } = Side.prototype;
    let previews = 0;
    t.mock.method(Side.prototype, 'choose', function (choice) {
      if (this.id === 'p1' && ++previews === failAt) {
        require(helper);
        return false;
      }
      return choose.call(this, choice);
    });
    const run = await runCli(['--oracle', '--fuzz', '101-101', '--views', 'both@spectator', '--out', out]);
    assert.equal(run.status, 1, run.stderr);
    assert.ok(run.stderr.includes(`Unexpected late simulator module load: ${helper}`));
    assert.match(run.stderr, /choices do not replay/);
    const [row] = JSON.parse(fs.readFileSync(out, 'utf8')).cases;
    assert.equal(row.outcome, 'unresolved');
    const failure = failAt === 1 ? row : row.byView['both@spectator'];
    assert.equal(failure.lateLoads, 1);
    assert.match(failure.error, /choices do not replay/);
  });
}
