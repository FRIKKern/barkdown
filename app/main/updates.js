// Updates (docs/RELEASE.md, phase 3): a background check against the channel feed a release carries. The feed is
// the GitHub release of the running channel, or BARKDOWN_UPDATE_URL for a rehearsal against a local one.
// A copy signed with a Developer ID keeps itself up to date (`auto`): a newer version is downloaded in the
// background and installed when the person quits, or at once when they press Restart now. The application never
// quits or restarts by itself. Any other copy downloads only when asked; signed ad hoc it cannot replace itself,
// so the install is refused with the reason. Before every install `snapshots.take` copies the profile, and the
// marker it returns is shown after the restart; without that copy nothing is installed.
const CHECK_DELAY_MS = 60 * 1000, CHECK_EVERY_MS = 6 * 60 * 60 * 1000;
// macOS unpacks and verifies the update it is given. After this long without an answer it counts as refused.
const HANDOVER_MS = 90 * 1000;
const reasonOf = (error, length = 200) => String(error?.message || error).split('\n')[0].slice(0, length);
function channelOf(version) { return /-nightly\.\d{8}\.\d+$/.test(version) ? 'nightly' : 'latest'; }
function createUpdates({ app, autoUpdater, version, platform = process.platform, feedUrl = process.env.BARKDOWN_UPDATE_URL || '', repository = null, signed = false, configDir = null, log = () => {}, onChange = () => {}, snapshots = null, native = null, timers = { setTimeout, clearTimeout } }) {
  const channel = channelOf(version);
  const auto = platform === 'darwin' && signed;
  const enabled = Boolean(feedUrl) || (app.isPackaged && Boolean(repository));
  let state = { phase: enabled ? 'idle' : 'off', channel, version, latest: null, percent: 0, message: enabled ? null : 'Updates run in the installed application.', checkedAt: null, signed, auto, failures: 0, trouble: null, snapshots: Boolean(snapshots), snapshot: snapshots?.current?.() || null };
  // quiet: the work at hand was started by the clock, not by a person. handover: the update is being given to macOS.
  let timer = null, pending = null, quiet = false, copying = false, handover = null, taken = false;
  const set = patch => { state = { ...state, ...patch }; onChange(status()); };
  // atQuit: the version that waits installs at the next quit. missed: the last try left this version running.
  function status() { return { ...state, atQuit: auto && !tried(), missed: auto && missedLast() }; }
  if (enabled) {
    // macOS has the update; the updater's own listener, added later, then quits the application.
    native?.on('update-downloaded', () => { if (handover) { taken = true; handover.answered(); } });
    autoUpdater.autoDownload = false; autoUpdater.autoInstallOnAppQuit = false; // the copy of the profile comes first; installAtQuit below does it
    autoUpdater.allowPrerelease = channel === 'nightly'; autoUpdater.channel = channel;
    autoUpdater.allowDowngrade = false; // after the channel: setting that turns downgrades on
    if (!app.isPackaged) {
      // Unpackaged, the updater reads its provider from a file, not from setFeedURL: write the rehearsal feed there.
      autoUpdater.forceDevUpdateConfig = true;
      if (feedUrl && configDir) { const fs = require('node:fs'), path = require('node:path'); const file = path.join(configDir, 'dev-app-update.yml'); fs.mkdirSync(configDir, { recursive: true }); fs.writeFileSync(file, `provider: generic\nurl: ${feedUrl}\nchannel: ${channel}\n`); autoUpdater.updateConfigPath = file; }
    }
    autoUpdater.setFeedURL(feedUrl ? { provider: 'generic', url: feedUrl, channel } : { provider: 'github', owner: repository.owner, repo: repository.repo, releaseType: channel === 'nightly' ? 'prerelease' : 'release', ...(channel === 'nightly' ? { channel } : {}) });
    autoUpdater.logger = { info: m => log('[updates] ' + m), warn: m => log('[updates] ' + m), error: m => log('[updates] ' + m), debug: () => {} };
    autoUpdater.on('checking-for-update', () => set({ phase: 'checking', message: null }));
    autoUpdater.on('update-available', info => set({ phase: 'available', latest: info.version, checkedAt: new Date().toISOString(), message: null }));
    autoUpdater.on('update-not-available', () => set({ phase: 'current', latest: null, checkedAt: new Date().toISOString(), message: null, failures: 0, trouble: null }));
    autoUpdater.on('download-progress', p => set({ phase: 'downloading', percent: Math.round(p.percent || 0) }));
    autoUpdater.on('update-downloaded', info => set({ phase: 'downloaded', latest: info.version, percent: 100, message: null, failures: 0, trouble: null }));
    autoUpdater.on('error', error => {
      if (handover) return handover.stop(error);
      if (quiet) return; // counted where the work was started
      set({ phase: state.phase === 'checking' || state.phase === 'downloading' ? 'error' : state.phase, message: reasonOf(error) });
    });
  }
  // Work the clock started and that did not succeed is counted, not announced: Settings says so after a few times.
  function missed(phase, error) { set({ phase, message: null, failures: state.failures + 1, trouble: reasonOf(error) }); }
  async function check({ background = false } = {}) {
    if (!enabled) return status();
    // A downloaded (or downloading) update stays the one to install: the background check a minute after launch and
    // every six hours would otherwise answer "available" again and take the Install button away. A newer version is
    // found by the first check after this one installs.
    if (['downloading', 'downloaded', 'snapshotting', 'installing'].includes(state.phase)) return status();
    if (pending) return pending;
    const before = state.phase;
    quiet = background && auto;
    pending = autoUpdater.checkForUpdates().then(() => status(), error => {
      if (quiet) missed(before === 'checking' ? 'idle' : before, error); else set({ phase: 'error', message: reasonOf(error) });
      return status();
    }).finally(() => { pending = null; quiet = false; });
    const answer = await pending;
    if (auto && state.phase === 'available') void fetch(); // not awaited: the check has its answer
    return answer;
  }
  async function fetch() {
    quiet = true;
    try { set({ phase: 'downloading', percent: 0, message: null }); await autoUpdater.downloadUpdate(); }
    catch (error) { missed('available', error); }
    finally { quiet = false; }
  }
  async function download() {
    if (!enabled || !['available', 'error'].includes(state.phase)) return status();
    // An error with no version found means the check itself failed; the updater has nothing to download and would
    // answer only with its own "Please check update first".
    if (!state.latest) { set({ message: 'No update has been found yet. Check for updates first.' }); return status(); }
    try { set({ phase: 'downloading', percent: 0, message: null }); await autoUpdater.downloadUpdate(); } catch (error) { set({ phase: 'error', message: reasonOf(error) }); }
    return status();
  }
  // The copy of the profile, always before an install. `ready` answers whether everything is saved; it throws the
  // reason when it is not. True when the copy is taken (or there was nothing to copy).
  async function copied({ ready, take = snapshots?.take }) {
    copying = true;
    try { await ready?.(); }
    catch (error) { copying = false; set({ message: `${reasonOf(error, 160)} Nothing was installed.` }); return false; }
    if (!snapshots) { copying = false; return true; }
    set({ phase: 'snapshotting', message: null });
    try { const marker = await take({ from: version, to: state.latest }); set({ phase: 'downloaded', snapshot: marker || state.snapshot }); return true; }
    catch (error) { set({ phase: 'downloaded', message: `The copy of the profile before the update could not be taken: ${reasonOf(error, 160)}. Nothing was installed.` }); return false; }
    finally { copying = false; }
  }
  // Asked for by the person in a copy that does not update itself: install now and open again.
  async function install(options = {}) {
    if (auto || state.phase !== 'downloaded' || copying) return status(); // a copy that updates itself: update-quit.js
    // Squirrel.Mac validates the new bundle's signature against the running one; ad hoc fails that.
    if (platform === 'darwin' && !signed) { set({ message: 'This copy is signed ad hoc and cannot replace itself. Install the new disk image from the release page; your notes and profiles are kept.' }); return status(); }
    if (!await copied(options)) return status();
    autoUpdater.autoRunAppAfterInstall = true;
    autoUpdater.quitAndInstall(false, true); return status();
  }
  // An install that was tried and left the old version running is not tried again by itself; Restart now and the
  // next version still are.
  function missedLast() { const s = state.snapshot; return Boolean(s?.tried && s.from === version && s.to !== version); }
  function tried() { return missedLast() && state.snapshot.to === state.latest; }
  function readyAtQuit() { return auto && state.phase === 'downloaded' && !copying && !tried(); }
  // The three steps update-quit.js takes in order. First the copy; true when the update may go on.
  async function prepareInstall(options = {}) {
    if (!auto || state.phase !== 'downloaded' || copying || !await copied(options)) return false;
    set({ phase: 'installing' }); return true;
  }
  // The application did not close after all.
  function keep() { if (state.phase === 'installing') set({ phase: 'downloaded' }); }
  // Then, with everything shut down, macOS gets the update and closes the application when it has it. `stopped` runs
  // once if it refuses or does not answer; what the updater would still do then is taken back.
  function handOver({ reopen, stopped }) {
    const before = native?.listeners('update-downloaded') || [];
    let limit = null;
    taken = false;
    handover = {
      answered: () => timers.clearTimeout(limit),
      stop: error => {
        handover = null; timers.clearTimeout(limit);
        for (const listener of native?.listeners('update-downloaded') || []) if (!before.includes(listener)) native.removeListener('update-downloaded', listener);
        log(`[updates] not installed: ${reasonOf(error)}`); stopped({ handed: taken });
      },
    };
    // Written before the try, so an install that takes the whole application down with it is not repeated either.
    try { const marker = snapshots?.tried?.(); if (marker) state = { ...state, snapshot: marker }; } catch (error) { return handover.stop(error); }
    limit = timers.setTimeout(() => handover?.stop(new Error('macOS did not take the update in time')), HANDOVER_MS);
    autoUpdater.autoRunAppAfterInstall = reopen;
    try { autoUpdater.quitAndInstall(!reopen, reopen); } catch (error) { handover?.stop(error); }
  }
  const handed = () => taken;
  function reopenAfter(on) { if (!taken) autoUpdater.autoRunAppAfterInstall = on; }
  function giveUp(error) { if (!taken) handover?.stop(error); }
  function start() { if (!enabled) return; timer = timers.setTimeout(() => { check({ background: true }).catch(() => {}); timer = timers.setTimeout(function again() { check({ background: true }).catch(() => {}); timer = timers.setTimeout(again, CHECK_EVERY_MS); }, CHECK_EVERY_MS); }, CHECK_DELAY_MS); timer.unref?.(); }
  function stop() { if (timer) timers.clearTimeout(timer); timer = null; }
  return Object.freeze({ status, check, download, install, readyAtQuit, prepareInstall, keep, handOver, handed, reopenAfter, giveUp, start, stop, channel, enabled });
}
module.exports = { createUpdates, channelOf, CHECK_DELAY_MS, CHECK_EVERY_MS, HANDOVER_MS };
