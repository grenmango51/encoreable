/**
 * Worker entry. The page starts this file as a blob Worker (play.pokemonshowdown.com
 * sends no Content-Security-Policy) and talks to it with
 * `{ id, method, args }` requests.
 *
 * Replies are `{ id, result }` or `{ id, error }`. Pushes the worker makes on its
 * own carry no `id` and a `push` name instead.
 *
 * The same file is also every reconstruction probe thread
 * (`node/worker_threads.js`). A thread is served by `scripts/lib/reconstruct.mjs`
 * itself, so it takes no requests here.
 */

import './node/globals.js';
import { isMainThread } from './node/worker_threads.js';
import { methods, rebuildEdit } from './engine.js';

// The upstream battle stream includes a developer console. No browser
// replay or recording should be able to evaluate console commands.
Object.defineProperty(self, 'eval', { value: () => { throw new Error('Console disabled'); }, writable: false });

// A pin or a dice search can take seconds of synchronous simulator work.
// Keep one separate worker per board, serialize its inference calls (the
// simulator has module-level instrumentation), and release it when idle.
const ANALYSIS = 'encoreable-analysis';
let analysis;
let idle;
let tail = Promise.resolve();
function analyse(method, args, onProgress) {
  const request = tail.then(() => new Promise((resolve, reject) => {
    clearTimeout(idle);
    analysis ||= new Worker(self.location.href, { name: ANALYSIS });
    const worker = analysis;
    const finish = () => {
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
      idle = setTimeout(() => {
        worker.terminate();
        analysis = null;
      }, 60000);
    };
    worker.onmessage = ({ data }) => {
      if (data.push === 'progress') onProgress?.(data.line);
      if (data.push) return;
      finish();
      if (data.error) reject(new Error(data.error));
      else resolve(data.result);
    };
    worker.onerror = worker.onmessageerror = event => {
      event.preventDefault();
      worker.terminate();
      analysis = null;
      reject(new Error(event.message || 'The analysis worker failed.'));
    };
    worker.postMessage({ id: 1, method, args });
  }));
  tail = request.catch(() => {});
  return request;
}

if (isMainThread) {
  const api = self.name === ANALYSIS ? { reconstructReplay: methods.reconstructReplay, conditionReplay: methods.conditionReplay, rebuildEdit } : {
    ...methods,
    // A function cannot be posted, so progress comes back as messages.
    reconstructReplay: ({ onProgress, ...options }) => analyse('reconstructReplay', [options], onProgress),
    conditionReplay: (...args) => analyse('conditionReplay', args),
    editTeams: (key, teams, token, options) => methods.editTeams(key, teams, token, options,
      search => analyse('rebuildEdit', [search])),
  };
  self.onmessage = async (event) => {
    const { id, method, args = [] } = event.data || {};
    const fn = Object.hasOwn(api, method) && api[method];
    if (!fn) {
      self.postMessage({ id, error: `unknown method "${method}"` });
      return;
    }
    try {
      if (method === 'reconstructReplay' || method === 'championsBattle') {
        args[0].onProgress = line => self.postMessage({ id, push: 'progress', line });
      }
      self.postMessage({ id, result: await fn(...args) });
    } catch (err) {
      self.postMessage({ id, error: String((err && err.stack) || err) });
    }
  };
  self.postMessage({ push: 'ready' });
}
