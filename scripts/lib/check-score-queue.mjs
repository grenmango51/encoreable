import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../local-score.mjs', import.meta.url));
const mutate = fileURLToPath(new URL('../local-mutate.mjs', import.meta.url));
const guardian = fileURLToPath(new URL('./background-unit.mjs', import.meta.url));
const self = fileURLToPath(import.meta.url);
const commit = '123456789abc';
const otherCommit = 'abcdef123456';

async function until(read) {
  for (let i = 0; i < 500; i++) {
    const value = read();
    if (value) return value;
    await sleep(20);
  }
  assert.fail('timed out waiting for the queue');
}

const read = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
const jsonLines = text => text.trimEnd().split('\n').filter(Boolean).map(line => JSON.parse(line));

function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'encoreable-score-check-'));
  const clock = path.join(root, 'clock');
  const clockScript = path.join(root, 'clock.mjs');
  const children = [];
  t.after(async () => {
    fs.writeFileSync(path.join(root, 'release'), '');
    for (const { child } of children) child.kill();
    await Promise.all(children.map(({ result }) => result));
    fs.rmSync(root, { force: true, recursive: true });
  });
  fs.writeFileSync(clock, '0');
  fs.writeFileSync(clockScript, `
    import fs from 'node:fs';
    const now = Date.now;
    const timer = globalThis.setTimeout;
    Date.now = () => now() + Number(fs.readFileSync(${JSON.stringify(clock)}, 'utf8'));
    globalThis.setTimeout = (fn, delay, ...args) => timer(fn, delay === 2000 ? 100 : delay, ...args);
  `);
  const start = (args, cwd) => {
    const child = spawn(process.execPath, ['--import', clockScript, script, ...args], { cwd });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', data => { stdout += data; });
    child.stderr.setEncoding('utf8').on('data', data => { stderr += data; });
    const result = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
    });
    children.push({ child, result });
    return { child, result, stdout: () => stdout, stderr: () => stderr };
  };
  const dispatch = (hosts, launcher = 'worker') => {
    const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
    return start(['--dispatch', root, '--hosts', hosts.join(','), '--prepare', 'true',
      '--remote', [process.execPath, self, launcher, root, '{host}', '{commit}'].map(quote).join(' ')]);
  };
  const submit = (name, ids, ref = commit) => {
    const dir = path.join(root, 'runs', name);
    fs.mkdirSync(dir, { recursive: true });
    const cases = ids.map(id => ({ id, view: 'both@spectator', cost: 1 }));
    fs.writeFileSync(path.join(dir, 'spec.json'), JSON.stringify({ commit: ref, dirty: false, cases }));
    return dir;
  };
  return {
    root, start, dispatch, submit,
    advance: ms => fs.writeFileSync(clock, String(ms)),
    log: () => jsonLines(read(path.join(root, 'workers.jsonl'))),
  };
}

async function results(dir) {
  await until(() => fs.existsSync(path.join(dir, 'done')));
  assert.equal(JSON.parse(read(path.join(dir, 'done'))).why, null);
  return jsonLines(read(path.join(dir, 'records.jsonl')));
}

async function worker(root, host, ref, background) {
  const log = path.join(root, 'workers.jsonl');
  const report = event => fs.appendFileSync(log, JSON.stringify({ host, ref, event, background }) + '\n');
  const first = !jsonLines(read(log)).some(row => row.host === host);
  report('start');
  const input = readline.createInterface({ input: process.stdin });
  if (host.endsWith('-eof') && background) input.on('close', async () => {
    report('draining');
    while (!fs.existsSync(path.join(root, 'release'))) await sleep(20);
    report('drained');
  });
  if (host === 'stuck' && first) return;
  const send = msg => console.log('@score ' + JSON.stringify(msg));
  const pace = host === 'replacement' && ref === commit ? 300 : 100;
  const scoreMeta = JSON.parse(read(path.join(root, 'mock-score-meta.json')) || '{}');
  send({ hello: { ...scoreMeta, commit: ref, dirty: false, threads: 1, pace } });
  if (host === 'no-room') { report('no-room'); return; }
  if (host === 'first-copy' && !background) {
    report('before-want');
    await until(() => fs.existsSync(path.join(root, 'first-copy-want')));
  }
  send({ want: true });
  let handedBack = false;
  input.on('line', async line => {
    const job = JSON.parse(line);
    if (!job) return input.close();
    if (job.beat) return;
    report(job.id ?? job.command);
    if (host.endsWith('-eof') && background) return;
    if ((!background && (host.startsWith('original') || host === 'first-copy') && ref === commit) || ref === otherCommit) return;
    if (host === 'memory' && !handedBack) {
      await until(() => jsonLines(read(log)).some(row => row.event === 'no-room'));
      handedBack = true;
      send({ at: job.at, back: 'memory' });
    } else {
      if (host.startsWith('steady')) await sleep(40);
      const record = background ? { records: [{ command: job.command }] }
        : { id: job.id, view: job.view, result: 'PASS' };
      send({ at: job.at, record });
    }
    send({ want: true });
  });
}

if (process.argv[2] === 'guard-parent') {
  const [lock, marker] = process.argv.slice(3);
  const fd = fs.openSync(lock, 'a+');
  execFileSync('flock', ['-nx', '3'], { stdio: ['ignore', 'ignore', 'inherit', fd] });
  const command = `echo $$ > '${marker}'; exec sleep 60`;
  spawn(process.execPath, [guardian, command], { detached: true, stdio: ['pipe', 'ignore', 'inherit', fd] });
} else if (process.argv[2] === 'worker-wrapper') {
  // The dispatcher may kill the wrapper while its SSH descendant keeps the
  // stdio pipes open. The next foreground host must not wait on those pipes.
  const worker = spawn(process.execPath, [self, 'worker', ...process.argv.slice(3)], { stdio: 'inherit' });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => worker.kill(signal));
  worker.once('close', code => { process.exitCode = code ?? 1; });
} else if (process.argv[2] === 'worker') {
  await worker(process.argv[3], process.argv[4], process.argv[5], process.argv.includes('--serve-background'));
} else {
  test('score restart keeps complete records and drops both kinds of unfinished tail', async t => {
    const q = sandbox(t);
    const complete = JSON.stringify({ id: 'keep', view: 'both@spectator', result: 'PASS' });
    const pending = JSON.stringify({ id: 'repeat', view: 'both@spectator', result: 'PASS' });
    const dirs = [q.submit('partial', ['keep', 'repeat']), q.submit('unterminated', ['keep', 'repeat'])];
    fs.writeFileSync(path.join(dirs[0], 'records.jsonl'), complete + '\n' + pending.slice(0, -5));
    fs.writeFileSync(path.join(dirs[1], 'records.jsonl'), complete + '\n' + pending);
    q.dispatch(['worker']);
    for (const dir of dirs) {
      const records = await results(dir);
      assert.deepEqual(records.map(row => row.id), ['keep', 'repeat']);
      assert.equal(records[1].host, 'worker');
    }
    assert.equal(q.log().filter(row => row.event === 'repeat').length, 2);
  });

  test('reattach follows the existing run after submitter hangup', async t => {
    const q = sandbox(t);
    const units = path.join(q.root, 'units');
    fs.writeFileSync(units, 'first\nsecond\n');
    const submitter = q.start(['--queue', q.root, '--background', units, '--commit', commit]);
    const id = await until(() => {
      const lane = path.join(q.root, 'background');
      const [name] = fs.existsSync(lane) ? fs.readdirSync(lane) : [];
      return name && fs.existsSync(path.join(lane, name, 'spec.json')) && name;
    });
    submitter.child.kill('SIGHUP');
    await submitter.result;
    const dir = path.join(q.root, 'background', id);
    assert.equal(fs.existsSync(path.join(dir, 'cancel')), false);
    assert.deepEqual(fs.readdirSync(path.dirname(dir)), [id]);
    const watcher = q.start(['--queue', q.root, '--reattach', `background/${id}`]);
    q.dispatch(['worker']);
    assert.equal((await results(dir)).length, 2);
    const watched = await watcher.result;
    assert.equal(watched.code, 0, watched.stderr);
    assert.deepEqual(jsonLines(watched.stdout).map(row => row.unit), [1, 2]);
    assert.deepEqual(fs.readdirSync(path.dirname(dir)), [id]);
  });

  test('scores and audits can submit and collect without a waiting client', async t => {
    const q = sandbox(t);
    const checkout = path.join(q.root, 'checkout');
    fs.mkdirSync(checkout);
    execFileSync('git', ['init', '-q', '--template='], { cwd: checkout });
    execFileSync('git', ['-c', 'user.name=Queue Test', '-c', 'user.email=queue@example.test',
      'commit', '-qm', 'test checkout', '--allow-empty'], { cwd: checkout });
    const cli = (...args) => q.start(['--queue', q.root, ...args], checkout).result;
    const units = path.join(q.root, 'units');
    fs.writeFileSync(units, 'first\nsecond\n');
    const [score, audit] = await Promise.all([
      cli('--submit-only', '--only', 'fuzz:101', '--views', 'p2@p1', '--budget', '2'),
      cli('--submit-only', '--background', units, '--commit', commit),
    ]);
    assert.equal(score.code, 0, score.stderr);
    assert.equal(audit.code, 0, audit.stderr);
    const scoreRef = score.stdout.trim();
    const auditRef = audit.stdout.trim();
    assert.match(scoreRef, /^runs\/[\w.-]+$/);
    assert.match(auditRef, /^background\/[\w.-]+$/);
    const status = await cli('--queue-status', `${scoreRef},${auditRef}`);
    assert.equal(status.code, 0, status.stderr);
    assert.deepEqual(JSON.parse(status.stdout), [scoreRef, auditRef].map(ref => ({ ref, done: null, bytes: 0 })));
    const pending = await cli('--collect', scoreRef);
    assert.equal(pending.code, 75, pending.stderr);
    const dir = path.join(q.root, scoreRef);
    const { pool, usage } = JSON.parse(read(path.join(dir, 'spec.json')));
    fs.writeFileSync(path.join(q.root, 'mock-score-meta.json'), JSON.stringify({ pool, usage }));
    q.dispatch(['worker']);
    assert.equal((await results(dir)).length, 1);
    assert.equal((await results(path.join(q.root, auditRef))).length, 2);
    const collected = await Promise.all([cli('--collect', scoreRef), cli('--collect', scoreRef)]);
    for (const result of collected) assert.equal(result.code, 0, result.stderr);
    const run = JSON.parse(read(path.join(dir, 'run.json')));
    assert.equal(run.tier, 'quick');
    assert.equal(run.budget, 2);
    assert.deepEqual(run.records.map(({ id, result }) => [id, result]), [['fuzz:101', 'PASS']]);
    assert.deepEqual(fs.readdirSync(path.join(q.root, 'runs')), [path.basename(scoreRef)]);
  });

  test('reattach streams complete records across chunk and poll boundaries', async t => {
    const q = sandbox(t);
    const dir = q.submit('run', ['first', 'second']);
    const file = path.join(dir, 'records.jsonl');
    const prefix = '{"id":"first","payload":"';
    const first = prefix + 'x'.repeat((1 << 20) - 1 - Buffer.byteLength(prefix)) + 'é"}\n';
    const second = '{"id":"second","result":"PASS"}';
    fs.writeFileSync(file, first + second);
    const watcher = q.start(['--queue', q.root, '--reattach', 'runs/run']);
    await until(() => watcher.stdout().endsWith('\n'));
    assert.equal(watcher.stdout(), first);
    fs.appendFileSync(file, '\n');
    fs.writeFileSync(path.join(dir, 'done'), '{"why":null,"crashed":0}\n');
    const watched = await watcher.result;
    assert.equal(watched.code, 0, watched.stderr);
    assert.equal(watched.stdout, first + second + '\n');
  });

  test('a stalled startup is closed and the same host is retried after backoff', async t => {
    const q = sandbox(t);
    const dir = q.submit('run', ['case']);
    const dispatcher = q.dispatch(['stuck']);
    await until(() => q.log().length);
    q.advance(20_000);
    await until(() => dispatcher.stderr().includes('worker startup timed out'));
    await sleep(250);
    assert.equal(q.log().filter(row => row.event === 'start').length, 1);
    q.advance(60_000);
    assert.equal((await results(dir))[0].host, 'stuck');
    assert.equal(q.log().filter(row => row.event === 'start').length, 2);
  });

  test('a slow replacement can finish an overdue case while another commit runs', async t => {
    const q = sandbox(t);
    const dir = q.submit('first', ['case']);
    q.dispatch(['original', 'replacement']);
    await until(() => q.log().some(row => row.event === 'case'));
    q.submit('second', ['other-case'], otherCommit);
    await until(() => q.log().some(row => row.event === 'other-case'));
    q.advance(65_000);
    assert.equal((await results(dir))[0].host, 'replacement');
  });

  test('a host waiting for memory does not block a recovered worker from taking a case', async t => {
    const q = sandbox(t);
    const dir = q.submit('run', ['first', 'second']);
    const dispatcher = q.dispatch(['memory', 'no-room']);
    assert.equal((await results(dir)).length, 2);
    assert.match(dispatcher.stderr(), /handed back .*memory low/);
    assert.equal(q.log().filter(row => row.event === 'first').length, 2);
  });

  test('foreground waits for a background worker with delayed EOF on the same host', async t => {
    const q = sandbox(t);
    const dir = path.join(q.root, 'background', 'audit');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'spec.json'), JSON.stringify({ commit, cases: [{ unit: 1, command: 'long-unit' }] }));
    q.dispatch(['slow-eof']);
    await until(() => q.log().some(row => row.event === 'long-unit'));
    const foreground = q.submit('score', ['case']);
    await until(() => q.log().some(row => row.event === 'draining'));
    await sleep(250);
    assert.equal(q.log().filter(row => row.event === 'start').length, 1);
    fs.writeFileSync(path.join(dir, 'cancel'), '');
    fs.writeFileSync(path.join(q.root, 'release'), '');
    assert.equal((await results(foreground))[0].host, 'slow-eof');
    const events = q.log().map(row => row.event);
    assert(events.indexOf('drained') < events.lastIndexOf('start'));
  });

  test('an audit reuses a parked score host while a foreground tail is still running', async t => {
    const q = sandbox(t);
    const foreground = q.submit('tail', ['long-case']);
    q.dispatch(['original', 'spare']);
    await until(() => q.log().some(row => row.host === 'original' && row.event === 'long-case'));
    const short = q.submit('short', ['short-case']);
    assert.equal((await results(short))[0].host, 'spare');
    const audit = path.join(q.root, 'background', 'audit');
    fs.mkdirSync(audit, { recursive: true });
    fs.writeFileSync(path.join(audit, 'spec.json'), JSON.stringify({ commit, cases: [{ unit: 1, command: 'audit-unit' }] }));
    assert.equal((await results(audit))[0].host, 'spare');
    assert.equal(fs.existsSync(path.join(foreground, 'done')), false);
    assert.equal(q.log().filter(row => row.host === 'original' && row.event === 'start').length, 1);
  });

  test('a new score uses a free host without draining an unrelated audit', async t => {
    const q = sandbox(t);
    const audit = path.join(q.root, 'background', 'audit');
    fs.mkdirSync(audit, { recursive: true });
    fs.writeFileSync(path.join(audit, 'spec.json'), JSON.stringify({ commit, cases: [{ unit: 1, command: 'long-unit' }] }));
    q.dispatch(['slow-eof', 'spare']);
    await until(() => q.log().some(row => row.event === 'long-unit'));
    const score = q.submit('score', ['case']);
    assert.equal((await results(score))[0].host, 'spare');
    assert.equal(q.log().some(row => row.host === 'slow-eof' && row.event === 'draining'), false);
  });

  const audit = (q, name, command, length, spec = {}) => {
    const dir = path.join(q.root, 'background', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'spec.tmp'), JSON.stringify({ commit, ...spec,
      cases: Array.from({ length }, (_, i) => ({ unit: i + 1, command })) }));
    fs.renameSync(path.join(dir, 'spec.tmp'), path.join(dir, 'spec.json'));
    return dir;
  };
  const ids = (name, length) => Array.from({ length }, (_, i) => `${name}-${i}`);

  test('an in-line audit is not stopped by a score that came later', async t => {
    const q = sandbox(t);
    audit(q, 'line', 'long-unit', 1, { inLine: true });
    q.dispatch(['slow-eof']);
    await until(() => q.log().some(row => row.event === 'long-unit'));
    q.submit('score', ['case']);
    await sleep(1000);
    assert.equal(q.log().some(row => ['draining', 'case'].includes(row.event)), false);
  });

  test('scores and in-line audits are served in the order they came, other audits after them', async t => {
    const q = sandbox(t);
    const patient = audit(q, 'patient', 'patient-unit', 2);
    const before = q.submit('before', ids('before', 60));
    q.dispatch(['steady-a', 'steady-b']);
    await until(() => q.log().some(row => row.event.startsWith('before-')));
    const line = audit(q, 'line', 'line-unit', 12, { inLine: true });
    await sleep(300);
    const after = q.submit('after', ids('after', 20), otherCommit.replace('a', 'e'));
    assert.equal((await results(line)).length, 12);
    assert.equal((await results(before)).length, 60);
    assert.equal((await results(after)).length, 20);
    assert.equal((await results(patient)).length, 2);
    const events = q.log().map(row => row.event.replace(/-\d+$/, ''));
    for (const [one, next] of [['before', 'line-unit'], ['line-unit', 'after'], ['after', 'patient-unit']]) {
      assert(events.lastIndexOf(one) < events.indexOf(next), `${one} before ${next}`);
    }
  });

  test('an overdue foreground copy reclaims an audit host after it drains', async t => {
    const q = sandbox(t);
    const foreground = q.submit('tail', ['long-case']);
    q.dispatch(['original', 'slow-eof']);
    await until(() => q.log().some(row => row.host === 'original' && row.event === 'long-case'));
    const audit = path.join(q.root, 'background', 'audit');
    fs.mkdirSync(audit, { recursive: true });
    fs.writeFileSync(path.join(audit, 'spec.json'), JSON.stringify({ commit, cases: [{ unit: 1, command: 'long-unit' }] }));
    await until(() => q.log().some(row => row.event === 'long-unit'));
    q.advance(65_000);
    await until(() => q.log().some(row => row.event === 'draining'));
    await sleep(250);
    assert.equal(q.log().filter(row => row.host === 'slow-eof' && row.event === 'start').length, 1);
    fs.writeFileSync(path.join(q.root, 'release'), '');
    assert.equal((await results(foreground))[0].host, 'slow-eof');
    const events = q.log().filter(row => row.host === 'slow-eof').map(row => row.event);
    assert(events.indexOf('drained') < events.indexOf('long-case'));
    assert.equal(fs.existsSync(path.join(audit, 'done')), false);
  });

  test('an overdue copy can move on from an audit worker that never drains', async t => {
    const q = sandbox(t);
    const score = q.submit('tail', ['long-case']);
    const dispatcher = q.dispatch(['original', 'slow-eof', 'second-eof'], 'worker-wrapper');
    await until(() => q.log().some(row => row.host === 'original' && row.event === 'long-case'));
    const audit = path.join(q.root, 'background', 'audit');
    fs.mkdirSync(audit, { recursive: true });
    fs.writeFileSync(path.join(audit, 'spec.json'), JSON.stringify({ commit, cases: [
      { unit: 1, command: 'first-unit' }, { unit: 2, command: 'second-unit' },
    ] }));
    await until(() => q.log().filter(row => row.event.endsWith('-unit')).length === 2);
    q.advance(65_000);
    await until(() => q.log().some(row => row.host === 'slow-eof' && row.event === 'draining'));
    assert.equal(q.log().some(row => row.host === 'second-eof' && row.event === 'draining'), false);
    q.advance(85_000);
    await until(() => q.log().some(row => row.host === 'second-eof' && row.event === 'draining'));
    assert.match(dispatcher.stderr(), /\[slow-eof .*worker drain timed out/);
    assert.equal(q.log().some(row => row.host === 'slow-eof' && row.event === 'drained'), false);
    fs.writeFileSync(path.join(q.root, 'release'), '');
    assert.equal((await results(score))[0].host, 'second-eof');
    assert.equal(q.log().filter(row => row.host === 'slow-eof' && row.event === 'start').length, 1);
  });

  test('another eligible score copy keeps the remaining idle host ahead of an audit', async t => {
    const q = sandbox(t);
    q.submit('tail', ['long-first', 'long-second']);
    q.dispatch(['original', 'original-other', 'first-copy', 'second-copy']);
    await until(() => q.log().filter(row => row.event.startsWith('long-')).length === 2);
    const audit = path.join(q.root, 'background', 'audit');
    fs.mkdirSync(audit, { recursive: true });
    fs.writeFileSync(path.join(audit, 'draft.json'), JSON.stringify({ commit, cases: [{ unit: 1, command: 'audit-unit' }] }));
    q.advance(65_000);
    fs.renameSync(path.join(audit, 'draft.json'), path.join(audit, 'spec.json'));
    await until(() => q.log().some(row => row.host === 'first-copy' && row.event === 'before-want'));
    const alive = path.join(q.root, 'alive');
    const firstTick = fs.statSync(alive).mtimeMs;
    const nextTick = await until(() => fs.statSync(alive).mtimeMs > firstTick && fs.statSync(alive).mtimeMs);
    await until(() => fs.statSync(alive).mtimeMs > nextTick);
    assert.equal(q.log().some(row => row.host === 'second-copy' && row.background), false);
    fs.writeFileSync(path.join(q.root, 'first-copy-want'), '');
    await until(() => q.log().some(row => row.host === 'second-copy' && row.event.startsWith('long-')));
    const events = q.log().filter(row => row.host === 'second-copy');
    assert.equal(events[0].background, false);
  });

  test('a hard-killed background parent loses its unit before releasing its host lock', { skip: process.platform !== 'linux' }, async t => {
    const q = sandbox(t);
    const lock = path.join(q.root, 'lock');
    const marker = path.join(q.root, 'command-pid');
    const parent = spawn(process.execPath, [self, 'guard-parent', lock, marker], { stdio: 'ignore' });
    const closed = once(parent, 'close');
    t.after(() => { parent.kill('SIGKILL'); return closed; });
    const pid = Number(await until(() => read(marker).trim()));
    const probe = () => spawnSync('flock', ['-ns', lock, 'true']).status;
    assert.equal(probe(), 1);
    parent.kill('SIGKILL');
    await closed;
    await until(() => probe() === 0);
    const state = read(`/proc/${pid}/stat`).split(') ')[1]?.[0];
    assert(!state || state === 'Z' || state === 'X', `background command still running (${state})`);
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
}
