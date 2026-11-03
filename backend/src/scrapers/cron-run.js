/**
 * cron-run.js — entry point of the Railway cron services (Dockerfile.cron).
 *
 *   weekly    -> weekly-update.js             (ufcdb-weekly, Mon + Thu)
 *   upcoming  -> upcoming-cards.js --apply    (ufcdb-upcoming, daily)
 *
 * Streams the job's one-line-per-step output. Both jobs write their full child
 * output to a log in the OS temp dir, which is gone once the container exits, so
 * on a failure the tail of that log is printed here and lands in the Railway logs.
 * A job that runs past its time limit is killed and counts as failed. Exits with
 * the job's exit code.
 *
 * Run: node -r dotenv/config src/scrapers/cron-run.js weekly|upcoming
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const JOBS = {
  weekly: { args: ['src/scrapers/weekly-update.js'], limitMin: 180 },
  upcoming: { args: ['src/scrapers/upcoming-cards.js', '--apply'], limitMin: 60 },
};
const LOG_TAIL_LINES = 300;
const BACKEND = path.resolve(__dirname, '../..');

const name = process.argv[2];
const job = JOBS[name];
if (!job) { console.error(`Usage: cron-run.js ${Object.keys(JOBS).join('|')}`); process.exit(1); }

console.log(`cron-run ${name} — ${new Date().toISOString()}`);
let out = '';
let timedOut = false;
const child = spawn('node', ['-r', 'dotenv/config', ...job.args], { cwd: BACKEND });
child.stdout.on('data', d => { out += d; process.stdout.write(d); });
child.stderr.on('data', d => { out += d; process.stdout.write(d); });
const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, job.limitMin * 60000);

child.on('close', code => {
  clearTimeout(timer);
  const status = timedOut ? `killed after ${job.limitMin} min` : `exit ${code}`;
  const ok = !timedOut && code === 0;
  if (!ok) {
    const m = out.match(/full log: (.+)/);
    const logFile = m && m[1].trim();
    if (logFile && fs.existsSync(logFile)) {
      const lines = fs.readFileSync(logFile, 'utf8').split('\n');
      console.log(`\n── last ${Math.min(LOG_TAIL_LINES, lines.length)} lines of ${logFile} ──`);
      console.log(lines.slice(-LOG_TAIL_LINES).join('\n'));
    }
  }
  console.log(`\ncron-run ${name}: ${ok ? 'OK' : 'FAILED'} (${status})`);
  process.exitCode = ok ? 0 : 1;
});
