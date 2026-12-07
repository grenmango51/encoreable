import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../local-score.mjs', import.meta.url));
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
  const start = args => {
    const child = spawn(process.execPath, ['--import', clockScript, script, ...args]);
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
  const dispatch = hosts => {
    const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
    return start(['--dispatch', root, '--hosts', hosts.join(','), '--prepare', 'true',
      '--remote', [process.execPath, self, 'worker', root, '{host}', '{commit}'].map(quote).join(' ')]);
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

function worker(root, host, ref, background) {
  const log = path.join(root, 'workers.jsonl');
  const report = event => fs.appendFileSync(log, JSON.stringify({ host, ref, event }) + '\n');
  const first = !jsonLines(read(log)).some(row => row.host === host);
  report('start');
  const input = readline.createInterface({ input: process.stdin });
  if (host === 'stuck' && first) return;
  const send = msg => console.log('@score ' + JSON.stringify(msg));
  const pace = host === 'replacement' && ref === commit ? 300 : 100;
  send({ hello: { commit: ref, dirty: false, threads: 1, pace } });
  if (host === 'no-room') { report('no-room'); return; }
  send({ want: true });
  let handedBack = false;
  input.on('line', async line => {
    const job = JSON.parse(line);
    if (!job) return input.close();
    if (job.beat) return;
    report(job.id ?? job.command);
    if ((host === 'original' && ref === commit) || ref === otherCommit) return;
    if (host === 'memory' && !handedBack) {
      await until(() => jsonLines(read(log)).some(row => row.event === 'no-room'));
      handedBack = true;
      send({ at: job.at, back: 'memory' });
    } else {
      const record = background ? { records: [{ command: job.command }] }
        : { id: job.id, view: job.view, result: 'PASS' };
      send({ at: job.at, record });
    }
    send({ want: true });
  });
}

if (process.argv[2] === 'worker') {
  worker(process.argv[3], process.argv[4], process.argv[5], process.argv.includes('--serve-background'));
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
}
