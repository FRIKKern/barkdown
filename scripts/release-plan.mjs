// The part of a release that is arithmetic: which version and tag a channel gets from the tags that
// exist, which tag the notes compare against, and which nightly a stable promotes. Pure, so it is
// tested without a repository (scripts/release-plan.test.mjs); scripts/release.mjs feeds it facts.
const NIGHTLY = /^v(\d+\.\d+\.\d+)-nightly\.(\d{8})\.(\d+)$/, STABLE = /^v\d+\.\d+\.\d+$/;
const VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
export const isNightlyTag = tag => typeof tag === 'string' && NIGHTLY.test(tag);
export const isStableTag = tag => typeof tag === 'string' && STABLE.test(tag);

// X.Y.Z as numbers, digit for digit: 0.10.0 is above 0.9.0, however long the parts are.
const compareVersions = (a, b) => {
  const x = a.split('.').map(BigInt), y = b.split('.').map(BigInt);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
};
// The highest stable shipped so far, whatever order the tags come in; null before the first.
const latestStable = stables => stables.map(tag => tag.slice(1)).reduce((top, v) => top === null || compareVersions(v, top) > 0 ? v : top, null);

function validDate(date) {
  if (typeof date !== 'string' || !/^\d{8}$/.test(date)) return false;
  const iso = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}`;
  const parsed = new Date(iso);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(iso + 'T');
}

// app/package.json holds the NEXT stable version: a nightly previews it, a stable releases it.
export function planRelease(options) {
  // The CLI passes null for omitted flags and undefined if a flag has no argument.
  const { channel, tags, manifestVersion, date, from, version } = { from: null, version: null, ...options };
  if (from === undefined) throw new Error('--from needs a nightly tag');
  if (version === undefined) throw new Error('--version needs X.Y.Z');
  const nightlies = tags.filter(isNightlyTag), stables = tags.filter(isStableTag);
  if (channel === 'nightly') {
    if (from !== null || version !== null) throw new Error('--from and --version are only for stable releases');
    if (typeof manifestVersion !== 'string' || !VERSION.test(manifestVersion)) throw new Error('app/package.json version must be X.Y.Z');
    // A nightly previews the next stable; one of a shipped version, or of one below the latest stable, sorts below the
    // stable Macs already run and can never be promoted.
    const shipped = latestStable(stables);
    if (shipped !== null && compareVersions(manifestVersion, shipped) <= 0) {
      const problem = stables.includes('v' + manifestVersion) ? `v${manifestVersion} already exists` : `${manifestVersion} is below the latest stable v${shipped}`;
      throw new Error(`${problem}; set app/package.json to ${nextPatch(shipped)}, the next stable`);
    }
    if (!validDate(date)) throw new Error('a nightly date must be a valid YYYYMMDD date');
    const prefix = `${manifestVersion}-nightly.${date}.`;
    let latest = 0n;
    for (const tag of nightlies) {
      if (!tag.startsWith('v' + prefix)) continue;
      const n = BigInt(tag.slice(prefix.length + 1));
      if (n > latest) latest = n;
    }
    const v = prefix + (latest + 1n);
    return { channel, version: v, tag: 'v' + v, previousTag: nightlies[0] || null, fromTag: null, prerelease: true };
  }
  if (channel === 'stable') {
    const fromTag = from ?? nightlies[0];
    if (fromTag === undefined) throw new Error('no nightly to promote; cut one first');
    if (!isNightlyTag(fromTag)) throw new Error(`${fromTag} is not a nightly tag`);
    if (!nightlies.includes(fromTag)) throw new Error(`nightly tag ${fromTag} does not exist`);
    const v = version ?? NIGHTLY.exec(fromTag)[1];
    if (typeof v !== 'string' || !VERSION.test(v)) throw new Error('a stable version is X.Y.Z');
    if (stables.includes('v' + v)) throw new Error(`v${v} already exists`);
    // A stable is published as latest: one below the latest stable would make releases/latest serve the older build
    // and leave every Mac on the newer one without an update.
    const shipped = latestStable(stables);
    if (shipped !== null && compareVersions(v, shipped) < 0) throw new Error(`v${v} is below the latest stable v${shipped}; a stable must be above every shipped stable`);
    return { channel, version: v, tag: 'v' + v, previousTag: stables[0] || null, fromTag, prerelease: false };
  }
  throw new Error('channel is nightly or stable');
}
export function nextPatch(version) {
  if (typeof version !== 'string' || !VERSION.test(version)) throw Error('A release version must be X.Y.Z');
  const [major, minor, patch] = version.split('.');
  return `${major}.${minor}.${BigInt(patch) + 1n}`;
}
// Whether a scheduled nightly is due: new commits on main since the last nightly, and at least six
// hours since it was cut. A manual nightly skips this. `isAncestor(lastSha, headSha)` says whether the
// last nightly's commit is behind HEAD.
export const NIGHTLY_GAP_MS = 6 * 60 * 60 * 1000;
export function nightlyDue({ lastNightly = null, headSha, isAncestor, now = Date.now() }) {
  if (!lastNightly) return { due: true, reason: 'no nightly yet' };
  const age = now - Date.parse(lastNightly.at);
  if (!Number.isFinite(age)) return { due: false, reason: 'the last nightly has no valid timestamp or the clock is invalid' };
  if (age < NIGHTLY_GAP_MS) return { due: false, reason: `the last nightly ${lastNightly.tag} is ${Math.round(age / 60000)} minutes old; six hours must pass` };
  if (lastNightly.sha === headSha) return { due: false, reason: `${lastNightly.tag} already shipped ${headSha.slice(0, 9)}` };
  if (!isAncestor(lastNightly.sha, headSha)) return { due: false, reason: `${lastNightly.tag} is not behind ${headSha.slice(0, 9)}; nothing to ship from here` };
  return { due: true, reason: `new commits since ${lastNightly.tag} and the gap has passed` };
}
// One updater feed for both Mac architectures. electron-builder writes <channel>-mac.yml per build, each
// listing its own zip and image; electron-updater on an Apple silicon Mac takes the file whose name holds
// "arm64" and on an Intel Mac one whose name does not, so the release carries one feed with every file.
// The feed's top-level path/sha512 (read by updaters older than the files list) stay the first feed's.
export function mergeMacFeeds(feeds) {
  if (!Array.isArray(feeds) || !feeds.length) throw Error('Expected at least one updater feed');
  const parse = text => {
    const lines = text.replace(/\r\n/g, '\n').trimEnd().split('\n'), start = lines.indexOf('files:');
    if (start < 0) throw new Error('a feed without a files list');
    let end = start + 1; while (end < lines.length && lines[end].startsWith('  ')) end++;
    const files = [];
    for (const line of lines.slice(start + 1, end)) {
      if (/^  - url: \S/.test(line)) files.push([line]);
      else if (/^    [\w-]+: /.test(line) && files.length) files.at(-1).push(line);
      else throw Error('Malformed updater files list');
    }
    if (!files.length || lines.lastIndexOf('files:') !== start) throw Error('Empty or repeated updater files list');
    const version = lines.find(line => line.startsWith('version: '))?.slice(9).trim();
    if (!version) throw new Error('a feed without a version');
    return { version, head: lines.slice(0, start + 1), files, tail: lines.slice(end) };
  };
  const parsed = feeds.map(parse);
  if (new Set(parsed.map(p => p.version)).size !== 1) throw new Error(`the feeds name different versions: ${parsed.map(p => p.version).join(', ')}`);
  const files = parsed.flatMap(p => p.files), urls = files.map(([line]) => {
    const url = line.slice('  - url: '.length).trim();
    return /^(['"])[\w.-]+\1$/.test(url) ? url.slice(1, -1) : url;
  });
  if (new Set(urls).size !== urls.length) throw new Error('two feeds list the same file: ' + urls.join(', '));
  return [...parsed[0].head, ...files.flat(), ...parsed[0].tail].join('\n') + '\n';
}

// A stable also carries each image under a name without its version, so the README's
// releases/latest/download/Barkdown-arm64.dmg always serves the newest stable. Nightlies are never "latest".
export const fixedImages = (channel, stages) => channel === 'stable' ? stages.map(st => ({ image: st.image, fixed: `Barkdown-${st.arch}.dmg` })) : [];
