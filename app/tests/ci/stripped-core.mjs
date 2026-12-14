// The Barkdown test against a stripped core (Barkpark decision 0020, "the Barkdown test is the rule
// for core"): the parity rows run against a Barkpark with only the plugins Barkdown's own runtime
// boots, and this says whether the server really did.
//
//   node app/tests/ci/stripped-core.mjs <server url> [barkpark checkout]
//
// Three things fail it: Barkdown's two runtime launches (main/local-barkpark-source.js) asking for
// different plugins; the parity workflow booting a list other than Barkdown's; and the running
// server reporting a plugin count (/status.json capabilities.plugins_enabled) other than that list's.
// A server that reports no count fails too: nothing to check is not a pass.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

/** Whether a /status.json body says the server runs exactly the expected plugins; the reason if not. */
export function judge(status, expected) {
  const got = status?.capabilities?.plugins_enabled;
  if (!Number.isInteger(got)) return `the server reports no plugin count (capabilities.plugins_enabled is ${JSON.stringify(got)})`;
  if (got !== expected.length) return `the server runs ${got} plugins, the stripped core is ${expected.length} (${expected.join(', ')})`;
  return null;
}

async function main([server, checkout]) {
  if (!server) throw new Error('usage: stripped-core.mjs <server url> [barkpark checkout]');
  const ours = barkdownPlugins(fs.readFileSync(SOURCE, 'utf8'));
  const ci = workflowPlugins(fs.readFileSync(WORKFLOW, 'utf8'));
  if (ci !== ours) throw new Error(`parity.yml boots ${JSON.stringify(ci)}, Barkdown's runtime boots ${JSON.stringify(ours)}`);
  const expected = registered(ours);
  const res = await fetch(new URL('/status.json', server), { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`/status.json answered ${res.status}`);
  const why = judge(await res.json(), expected);
  if (why) throw new Error(why);
  const all = checkout ? available(checkout) : null;
  const off = all ? all.filter((p) => !expected.includes(p)) : null;
  console.log(`Stripped core: ${expected.length}${all ? ` of ${all.length}` : ''} plugins on (${expected.join(', ')})${off ? `; off: ${off.join(', ')}` : ''}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(`::error::Stripped core: ${e.message}`);
    process.exit(1);
  });
}
