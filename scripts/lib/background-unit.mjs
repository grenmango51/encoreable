import { spawn } from 'node:child_process';

// The worker owns the writing end of stdin. A hard kill closes it just like
// orderly preemption. Keep the host lock (fd 3) through the command's exit.
const command = spawn('bash', ['-c', process.argv[2]], {
  detached: true,
  stdio: ['ignore', 'ignore', 'inherit', 3],
});
const stop = () => {
  if (!command.pid) return;
  try { process.kill(-command.pid, 'SIGKILL'); } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
};
process.stdin.resume();
process.stdin.once('end', stop);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, stop);
command.once('error', error => console.error(error.message));

let leftover = false;
command.once('exit', () => {
  try { process.kill(-command.pid, 0); leftover = true; } catch { /* the group is gone */ }
  if (leftover) stop();
});
command.once('close', (code) => {
  if (leftover) console.error('the command exited with processes of its own still running');
  process.stdin.destroy();
  process.exitCode = leftover ? 1 : code ?? 1;
});
