// Apple's notary service, with patience. A submission is polled rather than waited on in one call, so a
// dropped connection (a hosted runner logged "The Internet connection appears to be offline" mid-wait) or a
// slow queue (a new team's first images took over 90 minutes) costs a retry, not the release. Uses the
// APPLE_API_KEY (path to the .p8), APPLE_API_KEY_ID and APPLE_API_ISSUER the build is signed under.
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { redactUserFolders } from './redaction-note.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const timerLimit = 2 ** 31 - 1;
const serviceTimeout = 2 * 60_000;
const uploadTimeout = 20 * 60_000;

const KEY_ENV = ['APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER'];
const OTHER_AUTH_ENV = ['APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID', 'APPLE_KEYCHAIN', 'APPLE_KEYCHAIN_PROFILE'];

function authArgs(env) {
  const missing = KEY_ENV.filter(name => !env[name]?.trim());
  if (missing.length) throw new Error(`notarize: missing or blank ${missing.join(', ')}`);
  const conflicting = OTHER_AUTH_ENV.filter(name => env[name]?.trim());
  if (conflicting.length) throw new Error(`notarize: API key credentials conflict with ${conflicting.join(', ')}`);
  for (const name of KEY_ENV) {
    if (/[\x00-\x1f\x7f]/.test(env[name]) || (name !== 'APPLE_API_KEY' && /\s/.test(env[name]))) {
      throw new Error(`notarize: invalid ${name}`);
    }
  }
  return ['--key', env.APPLE_API_KEY, '--key-id', env.APPLE_API_KEY_ID, '--issuer', env.APPLE_API_ISSUER];
}

const duration = value => Number.isFinite(value) && value >= 0 && value <= timerLimit;
const safeOutput = text => redactUserFolders(text).value;
const commandFailure = (result, sanitize = safeOutput) => result.error?.code || sanitize(result.stderr || result.stdout || '').trim().slice(0, 300)
  || (result.signal ? `signal ${result.signal}` : `exit ${result.status}`);
const xcrun = (args, timeout) => spawnSync('xcrun', args, { encoding: 'utf8', timeout, killSignal: 'SIGKILL' });

export async function notarize(file, { minutes = 120, poll = 30000, retry = 60000, log = console.log } = {}) {
  const key = authArgs(process.env);
  const budget = typeof minutes === 'number' ? minutes * 60_000 : NaN;
  if (!duration(budget) || budget === 0 || !duration(poll) || !duration(retry)) throw new Error('notarize: invalid polling or retry limits');
  const credentials = KEY_ENV.flatMap(name => [process.env[name], JSON.stringify(process.env[name]).slice(1, -1)])
    .sort((a, b) => b.length - a.length);
  const sanitize = text => safeOutput(credentials.reduce((value, token) => value.replaceAll(token, '<redacted>'), text));
  const tool = (timeout, ...args) => {
    const result = xcrun(['notarytool', ...args, ...key, '--output-format', 'json'], timeout);
    if (result.error || result.status !== 0) return { failed: commandFailure(result, sanitize) };
    try {
      const reply = JSON.parse(result.stdout);
      if (reply && typeof reply === 'object' && !Array.isArray(reply)) return reply;
    } catch {
      // A transient bad response is retried just like a dropped connection.
    }
    return { failed: 'invalid JSON response' };
  };
  const name = path.basename(file);
  let id = null;
  for (let attempt = 1; !id; attempt++) {
    const submitted = tool(uploadTimeout, 'submit', file);
    if (typeof submitted.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]*$/.test(submitted.id)) id = submitted.id;
    if (id) break;
    const why = submitted.failed || 'missing or invalid submission id';
    if (attempt === 3) throw new Error(`notarytool could not submit ${name}: ${why}`);
    log(`notarize: submitting ${name} failed (${why}); retrying`);
    await sleep(retry);
  }
  log(`notarize: ${name} submitted as ${id}`);
  const started = performance.now();
  const remaining = () => Math.floor(budget - (performance.now() - started));
  const timedOut = () => new Error(`Apple had not finished ${name} (${id}) after ${minutes} minutes`);
  for (let unreadable = 0; ;) {
    await sleep(Math.min(poll, Math.max(0, remaining())));
    const left = remaining();
    if (left < 1) throw timedOut();
    const info = tool(Math.min(serviceTimeout, left), 'info', id);
    if (remaining() < 1) throw timedOut();
    if (Object.hasOwn(info, 'id') && info.id !== id) throw new Error(`notarytool returned a different submission id for ${name} (${id})`);
    if (info.status === 'Accepted') { log(`notarize: ${name} accepted after ${Math.round((performance.now() - started) / 60000)} minutes`); return id; }
    if (info.status && info.status !== 'In Progress') {
      const record = xcrun(['notarytool', 'log', id, ...key], serviceTimeout);
      const details = record.error ? commandFailure(record, sanitize) : sanitize(record.stdout || record.stderr || '');
      throw new Error(`Apple did not accept ${name} (${sanitize(String(info.status))}, ${id}):\n${details}`);
    }
    // A failed read (no status) is a connection that dropped, not a verdict; say so now and then.
    if (!info.status && ++unreadable % 10 === 1) log(`notarize: could not read ${id} (${info.failed || 'missing status'}); still asking`);
  }
}

// Stapling fetches the ticket from Apple too. Right after an acceptance the ticket may not be served yet: the hosted
// Intel runner lost that connection once ("The network connection was lost") and, on 30 October, got "CloudKit's
// response is inconsistent" (both stapler error 68) for over two minutes after its image was accepted. Twenty
// tries, thirty seconds apart, wait ten minutes for the ticket.
export async function staple(file, { attempts = 20, wait = 30000, log = console.log } = {}) {
  if (!Number.isSafeInteger(attempts) || attempts < 1 || !duration(wait)) throw new Error('staple: invalid retry limits');
  for (let attempt = 1; ; attempt++) {
    const r = xcrun(['stapler', 'staple', file], serviceTimeout);
    if (!r.error && r.status === 0) { log(`staple: ${path.basename(file)} stapled`); return; }
    const why = commandFailure(r);
    if (attempt === attempts) throw new Error(`stapler could not staple ${path.basename(file)} after ${attempts} tries: ${why}`);
    log(`staple: ${path.basename(file)} failed (${why}); again in ${Math.round(wait / 1000)} seconds`);
    await sleep(wait);
  }
}
