/** How a score run goes to the shared queue and comes back, with this file in the queue's place; the queue itself is tested in its own repository. */
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../local-score.mjs', import.meta.url));
const mutate = fileURLToPath(new URL('../local-mutate.mjs', import.meta.url));

async function until(read) {
  for (let i = 0; i < 500; i++) {
    const value = read();
    if (value) return value;
    await sleep(20);
  }
  assert.fail('timed out waiting for the queue');
}

const read = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';

/** A queue's folder, and an empty checkout to submit from: what a run is graded by comes from the script's own place. */
function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'encoreable-score-check-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const checkout = path.join(root, 'checkout');
  fs.mkdirSync(checkout);
  execFileSync('git', ['init', '-q', '--template='], { cwd: checkout });
  execFileSync('git', ['-c', 'user.name=Queue Test', '-c', 'user.email=queue@example.test',
    'commit', '-qm', 'test checkout', '--allow-empty'], { cwd: checkout });
  const score = (...args) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, '--queue', root, ...args], {
      cwd: checkout, env: { ...process.env, ENCOREABLE_QUEUE_POLL_MS: '100' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', data => { stdout += data; });
    child.stderr.setEncoding('utf8').on('data', data => { stderr += data; });
    child.once('error', reject);
    child.once('close', code => resolve({ code, stdout, stderr }));
  });
  /** The one submitted run's folder. */
  const run = () => {
    const lane = path.join(root, 'runs');
    const [name] = fs.existsSync(lane) ? fs.readdirSync(lane) : [];
    return name && fs.existsSync(path.join(lane, name, 'spec.json')) && path.join(lane, name);
  };
  return { root, checkout, score, run };
}

/** What a worker of this checkout says first. */
async function firstWords(cwd) {
  const child = spawn(process.execPath, [script, '--serve', '--threads', '1'], { cwd });
  try {
    for await (const line of readline.createInterface({ input: child.stdout })) {
      if (line.startsWith('@score ')) return JSON.parse(line.slice(7));
    }
    throw new Error('the worker said nothing');
  } finally { child.kill('SIGKILL'); }
}

const FINISHED = '{"why":null,"crashed":0}\n';
const CASE = ['--only', 'fuzz:101', '--views', 'p2@p1'];

describe('score queue', { concurrency: 4 }, () => {
test('a score is submitted, waits, and is graded in its own checkout', async t => {
  const q = sandbox(t);
  const sent = await q.score('--submit-only', ...CASE, '--budget', '2', '--priority', 'urgent', '--name', 'a trial');
  assert.equal(sent.code, 0, sent.stderr);
  const ref = sent.stdout.trim();
  assert.match(ref, /^runs\/[\w.-]+$/);
  const dir = path.join(q.root, ref);
  const spec = JSON.parse(read(path.join(dir, 'spec.json')));
  assert.deepEqual([spec.project, spec.name, spec.priority, spec.copies], ['encoreable', 'a trial', 'urgent', true]);
  assert.match(spec.worker, new RegExp(`run-branch\\.sh ${spec.expect.commit} node scripts/local-score\\.mjs --serve$`));
  assert.deepEqual(spec.cases.map(c => [c.id, c.view]), [['fuzz:101', 'p2@p1']]);
  // The queue leaves out a worker that does not say everything the run expects.
  const { hello } = await firstWords(q.checkout);
  assert.deepEqual({ ...hello, ...spec.expect }, hello);
  assert.equal((await q.score('--collect', ref)).code, 75);
  fs.writeFileSync(path.join(dir, 'records.jsonl'), JSON.stringify({ id: 'fuzz:101', view: 'p2@p1', result: 'PASS', host: 'one' }) + '\n');
  fs.writeFileSync(path.join(dir, 'done'), FINISHED);
  const collected = await q.score('--collect', ref);
  assert.equal(collected.code, 0, collected.stderr);
  const run = JSON.parse(read(path.join(dir, 'run.json')));
  assert.deepEqual([run.tier, run.budget, run.records.map(r => r.result)], ['quick', 2, ['PASS']]);
  assert.equal((await q.score('--submit-only', ...CASE, '--priority', 'soon')).code, 1);
});

test('a waiting score reads its records as they come, however they are cut', async t => {
  const q = sandbox(t);
  const out = path.join(q.root, 'run.json');
  const waiting = q.score(...CASE, '--budget', '2', '--out', out);
  const dir = await until(q.run);
  const line = JSON.stringify({ id: 'fuzz:101', view: 'p2@p1', result: 'PASS', error: 'ä'.repeat(100), host: 'one' }) + '\n';
  const bytes = Buffer.from(line);
  const half = bytes.indexOf(Buffer.from('ä')) + 1;
  fs.writeFileSync(path.join(dir, 'records.jsonl'), bytes.subarray(0, half));
  await sleep(250);
  fs.appendFileSync(path.join(dir, 'records.jsonl'), bytes.subarray(half));
  const { code, stderr } = await waiting;
  assert.equal(code, 0, stderr);
  assert.equal(JSON.parse(read(out)).records[0].error, 'ä'.repeat(100));
});

test('a worker grades the cases it is handed and ends when none is left', async () => {
  const child = spawn(process.execPath, [script, '--serve', '--threads', '1']);
  const said = [];
  for await (const line of readline.createInterface({ input: child.stdout })) {
    if (!line.startsWith('@score ')) continue;
    const msg = JSON.parse(line.slice(7));
    said.push(Object.keys(msg)[0]);
    if (msg.want) child.stdin.write(`${JSON.stringify(said.length === 2 ? { at: 7, budget: 1, id: 'fuzz:101', view: 'p2@p1' } : null)}\n`);
    if (msg.record) assert.deepEqual([msg.at, msg.record.id, msg.record.result], [7, 'fuzz:101', 'PASS']);
  }
  assert.deepEqual(said, ['hello', 'want', 'at', 'want']);
});

test('invalid views produce no mutation units', () => {
  const run = spawnSync(process.execPath, [mutate, '--queue-units', '--sample', '1', '--views', 'p2@pl'], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.equal(run.stdout, '');
  assert.match(run.stderr, /known score views/);
});

test('mutation merge rejects results swapped from a run with different grading options', t => {
  const q = sandbox(t);
  const dir = path.join(q.root, 'background', 'mutation');
  fs.mkdirSync(dir, { recursive: true });
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const file = 'scripts/lib/inference/infer.mjs';
  const id = `${file}:1:1:mock`;
  const minutes = 20;
  const make = (views, commit = head, ids = [id]) => {
    const manifest = createHash('sha256').update(JSON.stringify([commit, views, minutes, ids])).digest('hex');
    return ['baseline', ...ids].map((id, i) => {
      const command = `node scripts/local-mutate.mjs --queue-unit '${id}' --commit '${commit}' --manifest '${manifest}' --views '${views}' --timeout '${minutes}'`;
      return {
        unit: i + 1, command,
        records: [{ id, file, line: 1, passed: id === 'baseline', commit, manifest, views, minutes }],
      };
    });
  };
  const expected = make('p1@p2');
  const swapped = make('p2@p1');
  assert.deepEqual(expected.map(row => row.records[0].id), swapped.map(row => row.records[0].id));
  fs.writeFileSync(path.join(dir, 'spec.json'), JSON.stringify({
    commit: expected[0].records[0].commit.slice(0, 12),
    cases: expected.map(({ unit, command }) => ({ unit, command })),
  }));
  fs.writeFileSync(path.join(dir, 'done'), '{"why":null,"crashed":0}\n');
  const merge = rows => {
    fs.writeFileSync(path.join(dir, 'records.jsonl'), rows.map(row => JSON.stringify(row) + '\n').join(''));
    return spawnSync(process.execPath, [mutate, '--merge-queue', dir], { encoding: 'utf8' });
  };
  assert.match(merge(expected).stdout, /^planted bugs: 1;/);
  const rejected = merge(swapped);
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /invalid mutation result/);
  assert.match(merge(make('p1@p2', '0'.repeat(40))).stderr, /invalid mutation result/);
  const noBaseline = structuredClone(expected);
  noBaseline[0].records[0].passed = false;
  assert.match(merge(noBaseline).stderr, /no successful unmutated score/);
});

test('a queued hunt rejects missing or partial reports and keeps complete nonzero grades', t => {
  const q = sandbox(t);
  const inference = path.join(q.root, 'scripts', 'lib', 'inference');
  fs.mkdirSync(inference, { recursive: true });
  for (const name of ['evidence', 'knowledge', 'speed', 'infer']) {
    fs.writeFileSync(path.join(inference, name + '.mjs'), 'export const check = x => x < 3 || x >= 5;\n');
  }
  const real = { id: 'fuzz:1001', view: 'p2@p1', result: 'PASS' };
  const cached = path.join(q.root, '.cache', 'mutate');
  fs.mkdirSync(cached, { recursive: true });
  fs.writeFileSync(path.join(cached, 'real-1001-1001-p2@p1.json'), JSON.stringify({ records: [real] }));
  fs.writeFileSync(path.join(q.root, 'scripts', 'local-score.mjs'), `
    import fs from 'node:fs';
    if (process.env.MOCK_HUNT === 'timeout') {
      setInterval(() => {}, 1000);
    } else {
      const out = process.argv[process.argv.indexOf('--out') + 1];
      const records = process.env.MOCK_HUNT === 'partial' ? [] : [${JSON.stringify({ ...real, result: 'REMOVED' })}];
      fs.writeFileSync(out, JSON.stringify({ records }));
      process.exitCode = 1;
    }
  `);
  const id = execFileSync(process.execPath, [mutate, '--list', '--sample', '1'], { cwd: q.root, encoding: 'utf8' })
    .trimEnd().split('\n').at(-1).trim();
  const output = path.join(q.root, 'result.jsonl');
  const hunt = (mode, timeout) => spawnSync(process.execPath,
    [mutate, '--queue-hunt', '--hunt', id, '--seeds', '1001-1001', '--views', 'p2@p1', '--timeout', timeout],
    { cwd: q.root, encoding: 'utf8', env: { ...process.env, MOCK_HUNT: mode, ENCOREABLE_OUT: output } });
  for (const [mode, timeout, message] of [
    ['timeout', '0.01', /hunt score did not finish/],
    ['partial', '0.1', /incomplete hunt report/],
  ]) {
    const failed = hunt(mode, timeout);
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, message);
    assert.equal(fs.existsSync(output), false);
  }
  const succeeded = hunt('complete', '0.1');
  assert.equal(succeeded.status, 0, succeeded.stderr);
  assert.deepEqual(JSON.parse(read(output)).caught,
    [{ battle: real.id, view: real.view, why: 'removed a real spread' }]);
});
});
