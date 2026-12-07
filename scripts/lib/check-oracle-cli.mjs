import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import * as fuzz from './fuzz.mjs';
import * as inference from './inference/infer.mjs';
import { freshKnowledge } from './inference/knowledge.mjs';
import { simulatorLoadReport } from './oracle-choices.mjs';
import { battleLines } from './protocol.mjs';
import * as rebuild from './reconstruct.mjs';

const require = createRequire(import.meta.url);
const simulator = require.resolve('pokemon-showdown');
const { Battle, BattleStream, Side, Teams, TeamValidator, toID } = require(simulator);
const { extractChannelMessages } = require('pokemon-showdown/dist/sim/battle.js');
const { ENCOREABLE_CLI_CHECK: scenario, ENCOREABLE_CLI_CHECK_HELPER: helper } = process.env;
const view = 'both@spectator';

async function mockAudit() {
  const formatid = 'gen9championsvgc2026regmd';
  const closedTeam = [
    ['Gholdengo', 'Good as Gold', 'Leftovers'],
    ['Garchomp', 'Rough Skin', 'Rocky Helmet'],
    ['Incineroar', 'Intimidate', 'Sitrus Berry'],
    ['Sylveon', 'Pixilate', 'Life Orb'],
    ['Rotom-Wash', 'Levitate', 'Choice Scarf'],
    ['Pelipper', 'Drizzle', 'Focus Sash'],
  ].map(([species, ability, item]) => ({ species, ability, item, nature: 'Serious', level: 50, evs: { hp: 12 }, moves: ['Protect'] }));
  const closed = scenario === 'closed-sample';
  if (closed) assert.equal(TeamValidator.get(formatid).validateTeam(closedTeam), null);
  const inputLog = [
    `>start ${JSON.stringify({ formatid, seed: '1,2,3,4' })}`,
    ...(closed ? ['p1', 'p2'].map(side => `>player ${side} ${JSON.stringify({ name: side, team: Teams.pack(closedTeam) })}`) : []),
    ...(closed ? [] : [['Pikachu', 'Raichu'], ['Magikarp', 'Eevee']]).map((roster, i) => {
      const team = Teams.pack(roster.map(species => ({ species, gender: 'M', nature: 'Serious', moves: ['Splash'] })));
      return `>player p${i + 1} ${JSON.stringify({ name: `Player ${i + 1}`, team })}`;
    }),
    ...(closed ? [] : ['>p1 team 12', '>p2 team 12']),
  ];
  const stream = new BattleStream({ keepAlive: true });
  let ch1;
  try {
    await stream.write(inputLog.join('\n'));
    ch1 = extractChannelMessages(stream.battle.log.join('\n'), [1])[1];
  } finally {
    stream.destroy();
  }
  const game = { inputLog, ch1, choices: ['p1', 'p2'].map(side => ({ turn: 0, round: 0, side, raw: 'team 12' })) };
  let rebuilds = 0;
  mock.module(import.meta.resolve('./fuzz.mjs'), { namedExports: {
    ...fuzz, fuzzTeams: () => ({ teams: [] }), fuzzRecipe: () => ({}),
    async playFuzz() {
      if (scenario === 'generation') require(helper);
      return game;
    },
  } });
  mock.module(import.meta.resolve('./inference/infer.mjs'), { namedExports: {
    ...inference,
    async inferSpreads({ sets, battleDate, known }) {
      if (closed) {
        assert.equal(battleDate, '2026-12-07');
        assert.deepEqual(known, [true, false]);
        assert(sets[1].every(set => set.boxes?.item === 'assumed'));
      }
      if (scenario === 'sample-setup') {
        require(helper);
        throw new Error('injected sample inference failure');
      }
      return {
        knowledge: new Map(sets.flatMap((team, side) => team.map((set, i) => [
          `p${side + 1}:${i}`, freshKnowledge(side === 1 ? { ...set, evs: { hp: 32 } } : set, true),
        ]))),
        complete: true, pokemon: [], joints: [], work: { events: 0 },
      };
    },
  } });
  mock.module(import.meta.resolve('./reconstruct.mjs'), { namedExports: {
    ...rebuild,
    async reconstructRecorded() {
      if (++rebuilds === 2) require.cache[simulator].require(helper);
      return { inputLog: null, attempts: 1, stop: 'fixture rebuild miss' };
    },
  } });

  const { setPlayer } = Battle.prototype;
  Battle.prototype.setPlayer = function (side, options) {
    if (scenario === 'unsupported' && side === 'p1') {
      require(helper);
      this.random(2 ** 33);
    }
    const result = setPlayer.call(this, side, options);
    if (scenario === 'rebuild' && side === 'p2' && Teams.unpack(options.team)[0].evs?.hp === 32) this.add('-message', 'Changed candidate');
    return result;
  };
  if (['reproduction', 'view-setup', 'view-throw'].includes(scenario)) {
    const { choose } = Side.prototype;
    let previews = 0;
    // The first view plays its observation and the planted candidate before the second view starts.
    const failAt = { reproduction: 1, 'view-setup': 2, 'view-throw': 4 }[scenario];
    Side.prototype.choose = function (choice) {
      if (this.id === 'p1' && ++previews === failAt) {
        require(helper);
        if (scenario === 'view-throw') throw new Error('injected view setup failure');
        return false;
      }
      return choose.call(this, choice);
    };
  }

  const oracle = await import('./false-oracle.mjs');
  mock.module(import.meta.resolve('./false-oracle.mjs'), { namedExports: {
    ...oracle,
    async *oracleCases() {
      let planted = { oracle: 'matched', kept: true };
      const exclusions = [];
      if (scenario === 'cached-exclusion') {
        const cache = new Map();
        const impossible = battleLines(ch1, { keepPlayerMetadata: true });
        const gametype = impossible.indexOf('|gametype|doubles');
        assert.ok(gametype >= 0);
        impossible[gametype] = '|gametype|singles';
        const probe = key => oracle.cachedFixtureVerdict(cache, key, () => {
          if (key === 'load') require(helper);
          const trial = oracle.replayOracle(inputLog, [], impossible, 1);
          return { ...trial, oracle: trial.verdict };
        });
        assert.equal(probe('cached').oracle, 'excluded');
        assert.equal(probe('load').oracle, 'unresolved');
        assert.equal(probe('fresh').oracle, 'unresolved');
        exclusions.push({ projected: false, changes: {}, ...oracle.checkPartnerSlice(new Map(), {}, {}, () => probe('cached')) });
      } else {
        const trial = oracle.replayOracle(inputLog, [], battleLines(ch1, { keepPlayerMetadata: true }), 1);
        planted = { ...trial, oracle: trial.verdict, kept: true };
      }
      yield {
        id: 'late-review', played: [planted], exclusions, complete: true, inferenceCpuMs: 0,
        ...simulatorLoadReport(), ...oracle.fixtureRegressions({ planted, exclusions }),
      };
    },
  } });
}

if (scenario === 'check-setup') {
  const { setPlayer } = Battle.prototype;
  Battle.prototype.setPlayer = function (side, options) {
    if (!require.cache[helper] && new Error().stack.includes('at checkOracleNodeLimit ')) require(helper);
    return setPlayer.call(this, side, options);
  };
} else if (scenario) {
  await mockAudit();
}

function runCli(args, scenario, helper) {
  const preload = scenario ? ['--experimental-test-module-mocks', '--import', fileURLToPath(import.meta.url)] : [];
  return spawnSync(process.execPath, [...preload, ...args], { encoding: 'utf8', env: {
    ...process.env, ENCOREABLE_VERIFY_ORACLE: '1', ENCOREABLE_VERIFY_CHOICES: '0',
    ENCOREABLE_CLI_CHECK: scenario || '', ENCOREABLE_CLI_CHECK_HELPER: helper || '',
  } });
}

function scratch(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'encoreable-oracle-cli-'));
  const helper = join(dir, 'helper.json');
  fs.writeFileSync(helper, '{}');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, helper };
}

function assertLate(run, helper) {
  assert.equal(run.status, 1, run.stderr);
  assert.ok(run.stderr.includes(`Unexpected late simulator module loads (1): ${helper}`), run.stderr);
}

// Each CLI run has its own process. Once it loads a module late it stays tainted.
if (!scenario) {
  test('joint audit persists a late load before propagating a setup failure', t => {
    const { dir, helper } = scratch(t);
    const out = join(dir, 'samples.jsonl');
    const args = ['scripts/local-false.mjs', '--joint-samples', '0:3', '--only', 'fuzz:101', '--views', 'p2@p1', '--out', out];
    const run = runCli(args, 'sample-setup', helper);
    assertLate(run, helper);
    assert.match(run.stderr, /injected sample inference failure/);
    const saved = fs.readFileSync(out, 'utf8');
    const rows = saved.trimEnd().split('\n').map(JSON.parse);
    assert.equal(rows.length, 1);
    const [row] = rows;
    assert.equal(row.sample, 0);
    assert.equal(row.verdict, 'unresolved');
    assert.equal(row.lateLoads, 1);
    assert.deepEqual(row.lateModules, [helper]);
    assert.equal(row.error, 'injected sample inference failure');
    for (const command of [[...args, '--resume'], ['scripts/local-false.mjs', '--sample-report', out]]) {
      const read = runCli(command);
      assert.equal(read.status, 1, read.stderr);
      assert.ok(read.stderr.includes(`Saved audit rejected (1 late module load): ${helper}`), read.stderr);
    }
    assert.equal(fs.readFileSync(out, 'utf8'), saved);
  });

  test('the closed joint audit saves eliminated legal whole-team witnesses', t => {
    const { dir, helper } = scratch(t);
    const out = join(dir, 'closed.jsonl');
    const run = runCli([
      'scripts/local-false.mjs', '--joint-samples', '0:3', '--sheets', 'closed',
      '--only', 'fuzz:101', '--views', 'p2@p1/closed', '--out', out,
    ], 'closed-sample', helper);
    assert.equal(run.status, 0, run.stderr);
    const rows = fs.readFileSync(out, 'utf8').trimEnd().split('\n').map(JSON.parse);
    assert.equal(rows.length, 3);
    for (const row of rows) {
      assert.equal(row.usageMonth, '2026-11');
      assert.equal(row.verdict, 'witness');
      assert.equal(row.witnessSource, 'true-dice');
      assert(row.removed.length > 1);
      const team = Object.values(row.alternatives);
      assert.equal(team.length, 6);
      const items = team.map(set => toID(set.item)).filter(Boolean);
      assert.equal(new Set(items).size, items.length);
      assert(row.setupEvents + row.sampleEvents > 0);
    }
    const report = runCli(['scripts/local-false.mjs', '--sample-report', out]);
    assert.equal(report.status, 0, report.stderr);
    assert.match(report.stdout, /fuzz total  1 views, 3 drawn, 0 impossible, 3 possible/);
    assert.match(report.stdout, /FALSE ELIMINATION sample 0/);
  });

  test('joint audit exits on a late rebuild and resume names and counts the saved load', t => {
    const { dir, helper } = scratch(t);
    const out = join(dir, 'samples.jsonl');
    const args = ['scripts/local-false.mjs', '--joint-samples', '0:3', '--only', 'fuzz:101', '--views', 'p2@p1', '--out', out];
    const run = runCli(args, 'rebuild', helper);
    assertLate(run, helper);
    const saved = fs.readFileSync(out, 'utf8');
    const rows = saved.trimEnd().split('\n').map(JSON.parse);
    assert.deepEqual(rows.map(row => [row.verdict, row.lateLoads]), [['excluded', 0], ['unresolved', 1]]);
    assert.deepEqual(rows[1].lateModules, [helper]);
    assert.deepEqual(rows[1].reasons, ['late load']);
    assert.doesNotMatch(run.stdout, /1 excluded/);
    const resume = runCli([...args, '--resume']);
    assert.equal(resume.status, 1, resume.stderr);
    assert.ok(resume.stderr.includes(`Saved audit rejected (1 late module load): ${helper}`), resume.stderr);
    assert.equal(fs.readFileSync(out, 'utf8'), saved);
  });

  for (const phase of ['unsupported', 'cached-exclusion']) {
    test(`a late module load invalidates the ${phase} fixture report`, t => {
      const { dir, helper } = scratch(t);
      const out = join(dir, 'fixture.json');
      const run = runCli(['scripts/local-false.mjs', '--oracle', '--only', 'late-review', '--out', out], phase, helper);
      assertLate(run, helper);
      const contents = fs.readFileSync(out, 'utf8');
      const [row] = JSON.parse(contents).cases;
      assert.equal(row.lateLoads, 1);
      assert.doesNotMatch(contents, /"oracle": "excluded"/);
      if (phase === 'unsupported') {
        assert.match(run.stderr, /expected the planted team to replay/);
        assert.deepEqual(row.played[0].reasons, ['late load', 'unsupported draw']);
      } else {
        assert.equal(row.exclusions[0].oracle, 'unresolved');
        assert.equal(row.exclusions[0].unresolved, 1);
      }
    });
  }

  for (const phase of ['generation', 'reproduction', 'view-setup']) {
    test(`fuzz reports a late load in ${phase}`, t => {
      const { dir, helper } = scratch(t);
      const out = join(dir, 'fuzz.json');
      const args = ['scripts/local-false.mjs', '--oracle', '--fuzz', '101-101', '--views', view, '--out', out];
      if (phase === 'generation') {
        fs.writeFileSync(out, JSON.stringify({
          oracleFuzz: { range: '101-101', cap: 1, views: [view], shard: '0/1', verifyOracle: true },
          cases: [{ id: 'fuzz:101', number: 101, seconds: 0, outcome: 'clean', byView: {} }],
        }));
        args.push('--resume');
      }
      const run = runCli(args, phase, helper);
      assertLate(run, helper);
      const [row] = JSON.parse(fs.readFileSync(out, 'utf8')).cases;
      assert.equal(row.lateLoads, 1);
      assert.equal(row.outcome, 'unresolved');
      if (phase !== 'generation') assert.match(run.stderr, /choices do not replay/);
      else {
        const resume = runCli(args);
        assert.equal(resume.status, 1, resume.stderr);
        assert.ok(resume.stderr.includes(`Saved audit rejected (1 late module load): ${helper}`), resume.stderr);
      }
    });
  }

  test('a thrown fuzz-view replay keeps earlier findings and marks the report', t => {
    const { dir, helper } = scratch(t);
    const out = join(dir, 'fuzz.json');
    const run = runCli(['scripts/local-false.mjs', '--oracle', '--fuzz', '101-101', '--views', `p2@p1,${view}`, '--out', out], 'view-throw', helper);
    assertLate(run, helper);
    const [row] = JSON.parse(fs.readFileSync(out, 'utf8')).cases;
    assert.deepEqual(row.lateModules, [helper]);
    assert.equal(row.error, undefined);
    assert.equal(row.byView['p2@p1'].findings[0].outcome, 'soundnessFailure');
    assert.equal(row.byView['p2@p1'].lateLoads, 1);
    assert.match(row.byView[view].error, /injected view setup failure/);
    assert.equal(row.byView[view].lateLoads, 1);
  });

  test('a late module load in the check setup replay exits 1', t => {
    const { helper } = scratch(t);
    assertLate(runCli(['scripts/local-check.mjs'], 'check-setup', helper), helper);
  });
}
