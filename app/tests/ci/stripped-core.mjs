// The Barkdown test against a stripped core (Barkpark decision 0020, "the Barkdown test is the rule
// for core"): the parity rows run against a Barkpark with only the plugins Barkdown's own runtime
// boots, and this says whether the server really did.
//
//   node app/tests/ci/stripped-core.mjs <server url> [barkpark checkout]
//
// Three things fail it: Barkdown's two runtime launches (main/local-barkpark-source.js) asking for
// different plugins; the parity workflow booting a list other than Barkdown's; and the running
// server naming (GET /v1/plugins, read with the token this run's own server was started with) a plugin
// outside that list, or missing one on it. The one plugin allowed beyond the list is in ADDED_BY_BARKPARK.
// A server that names no plugins fails too: nothing to check is not a pass.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ownedServer } from '../lib/bp-runner.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const SOURCE = path.join(root, 'app/main/local-barkpark-source.js');
export const WORKFLOW = path.join(root, '.github/workflows/parity.yml');

const unique = (values, where) => {
  if (!values.length) throw new Error(`No BARKPARK_PLUGINS in ${where}`);
  const set = [...new Set(values)];
  if (set.length > 1) throw new Error(`${where} asks for different plugins: ${set.map((v) => JSON.stringify(v)).join(' and ')}`);
  return set[0];
};

/** The plugin list Barkdown's own runtime boots: every launch in local-barkpark-source.js must agree. */
export const barkdownPlugins = (text) => unique([...text.matchAll(/BARKPARK_PLUGINS:\s*'([^']*)'/g)].map((m) => m[1]), 'local-barkpark-source.js');

/** The plugin list the parity workflow boots its Barkpark with (one env line, quoted or not). */
export const workflowPlugins = (text) => unique([...text.matchAll(/^\s*BARKPARK_PLUGINS:\s*['"]?([^'"#\n]*?)['"]?\s*(?:#.*)?$/gm)].map((m) => m[1]), 'parity.yml');

/** Plugins Barkpark adds to any non-empty list by itself, so a server may run them although Barkdown never
 *  asked. indx (its optional search engine) was part of core at app/BARKPARK_REF and got a manifest of its
 *  own in barkpark#36668; without an Indx address and login it stays idle and search uses Postgres, so
 *  nothing in Barkdown changes. An older Barkpark does not name it, so it is allowed, never required. */
export const ADDED_BY_BARKPARK = Object.freeze(['indx']);

/** The plugins a Barkpark registers for a BARKPARK_PLUGINS value, as Barkpark.Plugins.EnvConfig.parse
 *  reads it: names trimmed, blanks dropped, media added to any non-empty list; empty means none. */
export function registered(value) {
  const names = [...new Set(value.split(',').map((s) => s.trim()).filter(Boolean))];
  return names.length && !names.includes('media') ? [...names, 'media'] : names;
}

/** The plugin directories a Barkpark checkout carries (api/priv/plugins/<name>). */
export function available(checkout) {
  const dir = path.join(checkout, 'api/priv/plugins');
  return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
}

/** Whether a GET /v1/plugins body names exactly the expected plugins, give or take the ones Barkpark adds
 *  itself; the reason if not. An empty expected list is the kill switch, which adds nothing. */
export function judge(roster, expected) {
  const names = Array.isArray(roster?.plugins) ? roster.plugins.map((p) => p?.name) : null;
  if (!names?.every((n) => typeof n === 'string' && n)) return 'the server does not name its plugins (GET /v1/plugins)';
  const allowed = expected.length ? [...expected, ...ADDED_BY_BARKPARK] : [];
  const unknown = names.filter((n) => !allowed.includes(n));
  const missing = expected.filter((n) => !names.includes(n));
  const core = `the stripped core is ${expected.join(', ') || 'empty'}`;
  if (unknown.length) return `the server also runs ${unknown.join(', ')}; ${core}`;
  if (missing.length) return `the server does not run ${missing.join(', ')}; ${core}`;
  return null;
}

async function main([server, checkout]) {
  if (!server) throw new Error('usage: stripped-core.mjs <server url> [barkpark checkout]');
  const ours = barkdownPlugins(fs.readFileSync(SOURCE, 'utf8'));
  const ci = workflowPlugins(fs.readFileSync(WORKFLOW, 'utf8'));
  if (ci !== ours) throw new Error(`parity.yml boots ${JSON.stringify(ci)}, Barkdown's runtime boots ${JSON.stringify(ours)}`);
  const expected = registered(ours);
  const own = ownedServer();
  if (!own) throw new Error('this run started no Barkpark of its own (BARKDOWN_OWNED_RUNTIME is not set)');
  if (new URL(server).origin !== new URL(own.server).origin) throw new Error(`${server} is not the server this run started (${own.server})`);
  const res = await fetch(new URL('/v1/plugins', own.server), {
    headers: { authorization: `Bearer ${own.token}` }, signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`/v1/plugins answered ${res.status}`);
  const roster = await res.json();
  const why = judge(roster, expected);
  if (why) throw new Error(why);
  const on = roster.plugins.map((p) => p.name);
  const added = on.filter((p) => !expected.includes(p));
  const all = checkout ? available(checkout) : null;
  const off = all ? all.filter((p) => !on.includes(p)) : null;
  console.log(`Stripped core: ${on.length}${all ? ` of ${all.length}` : ''} plugins on (${expected.join(', ')}${added.length ? `; added by Barkpark: ${added.join(', ')}` : ''})${off ? `; off: ${off.join(', ')}` : ''}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`::error::Stripped core: ${e.message}`);
    process.exit(1);
  });
}
