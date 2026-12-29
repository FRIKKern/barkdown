const { app, Notification, BrowserWindow, ipcMain, dialog, shell, safeStorage, Menu, session, clipboard, powerMonitor } = require('electron');
// First: decides once whether the CLI is fenced and drops the dev opt-in from this process's command line.
const { relaunchArgs } = require('./cli-spawn');
const path = require('path');
const fs = require('fs');
const store = require('./store');
const documents = require('./documents');
const files = require('./files');
const git = require('./git');
const agent = require('./agent');
const { assertProviderFolder } = require('./provider-folder');
const { captureScope } = require('./providers/run-scope');
const barkpark = require('./barkpark');
const canvasBundle = require('./canvas-bundle');
const terminal = require('./terminal');
const { LocalBarkpark } = require('./local-barkpark');
const { SourceDriver, validate: validateLocal } = require('./local-barkpark-source');
const { createUnsavedWords } = require('./paper-unsaved');
const crypto = require('crypto');
const credentialDurability = require('./credential-durability').createCredentialDurability({ safeStorage, sessionData: () => app.getPath('sessionData') });
let runtimeReadyHook = null, portable = null, migrationSwitch = null, profileRegistry = null, profileService = null, profileGate = null, profilePool = null, profileConnection = null, profileConnectionOwner = null, appSettingsStore = null, goalService = null;
// Profiles are the ordinary launch (legacy retirement R2, D-profiles-default). `--legacy` keeps the
// single legacy library for development tours until R4 removes it; `--profiles` is accepted and means nothing more.
const PROFILE_MODE = !process.argv.includes('--legacy');
let authorityOwnership = null, adoptionView = null, bootBusy = false;
let preparation = null, preparationForeground = null;
let localRuntime = null, localConfigKey = '';
let catalogGeneration = 0;
const paperNavigation = require('./paper-navigation').createPaperNavigation(store);
const paperConnection = require('./paper-connection').createPaperConnection({
  config: () => ({ ...barkparkConfig(), connectionOwner: [store.dir(), profileService?.view()?.profileId || null, readSettings().barkpark.local?.enabled ? readSettings().barkpark.local : null] }),
  cliScope: c => barkpark.cliScope(c),
  notify: body => {
    // Never hold a save or a quit behind a modal dialog.
    try { new Notification({ title: 'Barkdown · Paper', body }).show(); } catch { console.warn(body); }
  },
});
let localTransition = Promise.resolve(), localStartupError = null;
const claudeProvider = require('./providers/claude');
const codexProvider = require('./providers/codex');
let providerLogin = null;
// The user's login-shell PATH, for finding and running their own tools (C088 S1). Started now so it is
// ready by the time a chat or a sign-in check needs it; never applied to the packaged runtime.
const shellEnvironment = require('./shell-environment').install(require('./shell-environment').createShellEnvironment({ log: line => console.error(line) }), { hydrate: process.env.BARKDOWN_SHELL_ENV !== 'off' });
const providerEnvReady = () => require('./shell-environment').providerEnvReady();
// Updates (C086, docs/RELEASE.md phase 3): checked and downloaded in the background, installed only by Restart now.
let updates, updateReady = null;
const updateCopy = require('./update-copy').createUpdateCopy({ userData: () => app.getPath('userData'), profiles: () => profileRegistry.root, log: line => console.error(line) });
const updateRestart = require('./update-restart').createUpdateRestart({ app, updates: () => updates, ready: async () => { await flushCookies(); await updateReady(); }, copy: updateCopy, relaunch: () => openAgain(), cancel: () => quitSettlement.release(),
  // The cookies were written before the last check, so the quit that follows it at once waits for nothing.
  hold: () => { cookiesFlushed = true; for (const service of syncServices.values()) service.stop(); return () => syncService()?.resume(); } });
// Where Barkdown does not update itself: the copy of the profile taken before an update installs (docs/RELEASE.md, phase 3): an export into the
// application's own folder, no picker, never removed; a marker names it so Settings › About can point at it
// after the restart, whether or not the new version opened the profile. Without a local runtime there is
// nothing local to copy, and the install goes ahead.
function updateSnapshots() {
  const fs = require('node:fs'), path = require('node:path');
  const markerFile = () => path.join(app.getPath('userData'), 'update-snapshot.json');
  const current = () => { try { const m = JSON.parse(fs.readFileSync(markerFile(), 'utf8')); return m?.version === 1 && fs.existsSync(path.join(m.folder, 'manifest.json')) ? m : null; } catch { return null; } };
  return { current, take: async ({ from, to }) => {
    const local = readSettings().barkpark.local; if (!local?.enabled || !portable) return null;
    const profileId = profileService.view().profileId;
    const done = await portable.exportTo(profileId, path.join(app.getPath('userData'), 'update-snapshots'), { name: `Before Barkdown ${to} - ${new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '')}` });
    return updateCopy.record({ from, to, profileId, folder: done.folder, at: new Date().toISOString() });
  } };
}
function installUpdates() {
  const packaged = app.isPackaged;
  // codesign prints "Signature=adhoc" for an ad hoc signature; a Developer ID signature names its authority.
  let signed = false; try { if (packaged && process.platform === 'darwin') { const out = require('node:child_process').spawnSync('codesign', ['-dv', '--verbose=2', process.execPath], { encoding: 'utf8' }); signed = out.status === 0 && !/Signature=adhoc/.test(out.stderr + out.stdout) && /Authority=Developer ID Application/.test(out.stderr + out.stdout); } } catch { signed = false; }
  updates = require('./updates').createUpdates({ app, autoUpdater: require('electron-updater').autoUpdater, native: process.platform === 'darwin' ? require('electron').autoUpdater : null, version: app.getVersion(), repository: { owner: 'FRIKKern', repo: 'barkdown' }, signed, configDir: app.getPath('userData'), snapshots: signed ? updateCopy : updateSnapshots(), log: line => console.error(line), onChange: status => { if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('updates:changed', status); } });
  updates.start();
}
function loginService() { return providerLogin ||= require('./provider-login').createProviderLogin({ storeDir: app.getPath('userData'), binaryFor: provider => readSettings().providerBinary?.[provider] || '' }); }
// Which file is the user's tool, and whether it answers like one (C088 S2).
const providerTools = require('./provider-tools').createProviderTools({ settings: () => readSettings(), env: () => require('./shell-environment').providerEnvReady() });
const assertProviderAuthentication = require('./provider-authentication').createProviderAuthentication({ checkLogin: provider => loginService().check(provider) });

const providerDiscovery = require('./provider-discovery').createProviderDiscovery({ service: loginService });
function deviceSignedIn(provider) { return providerDiscovery.available(provider); }
function providerStatus() {
  return { claude: { loggedIn: deviceSignedIn('claude'), effort: claudeProvider.defaultEffort(), model: claudeProvider.defaultModel() }, codex: { loggedIn: deviceSignedIn('codex'), model: codexProvider.defaultModel(), effort: codexProvider.defaultEffort() }, api: { hasKey: Boolean(readSettings().apiKeyEncrypted) || Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) } };
}
function defaultProvider() {
  if (process.env.BARKDOWN_PROVIDER) return process.env.BARKDOWN_PROVIDER;
  const status = providerStatus();
  return status.claude.loggedIn ? 'claude' : status.codex.loggedIn ? 'codex' : 'api';
}

const DEV = process.argv.includes('--dev');
let win = null;

// ---------- settings ----------
// A process that cannot answer a keychain prompt (the nightly schedule under launchd) would lose every cookie
// across a relaunch: Chromium's cookie key lives in the keychain. The schedule opts into Chromium's mock
// keychain for its test runs; a person's own Barkdown never does.
if (process.env.BARKDOWN_MOCK_KEYCHAIN === '1') app.commandLine.appendSwitch('use-mock-keychain');
const DEFAULT_SETTINGS = { approvals: 'none', sidebarWidth: 200, chatWidth: 60, theme: 'system', model: 'claude-opus-5', provider: null, claudeModel: '', codexModel: '', providerBinary: { claude: '', codex: '' }, apiKeyEncrypted: null, browser: { mode: 'auto', loggedOut: false, sites: { mode: 'all', list: [] }, blocking: { enabled: true, allow: [] } }, barkpark: { enabled: false, server: '', tokenEncrypted: null, dataset: 'production', writes: false, viaCli: false, local: { enabled: false, source: '', port: 4540, pgPort: 5540 } }, recentFolders: [], windowBounds: null };

function prepareProfileWriter(profileId) {
  const selected = profileRegistry.load().selectedProfileId;
  const { storeDir } = profileRegistry.storeFor(profileId);
  const source = store.createStore(storeDir, { create: false });
  return require('./writer-admission').controller(source).prepareStartup(() => {
    authorityOwnership.assertOwned();
    if (profileRegistry.load().selectedProfileId !== selected || profileRegistry.storeFor(profileId).storeDir !== storeDir) {
      throw new Error('The library selection changed. Reopen the library to check its ownership.');
    }
  });
}

async function checkProfileWriterBeforeSwitch(profileId) {
  if (process.platform !== 'darwin') return;
  let repair, failure;
  try { repair = prepareProfileWriter(profileId); } catch (error) { failure = error; }
  if (!repair && !failure) return;
  const recovery = require('./adoption-window').createAdoptionWindow({ parent: win });
  try {
    if (failure) {
      await recovery.choose({ status: 'blocked', error: failure.message, actions: ['cancel'] });
      throw failure;
    }
    const choice = await recovery.choose({ status: 'repairable', actions: ['repair-writer', 'cancel'] });
    if (choice !== 'repair-writer') throw new Error('Library switch canceled. Your current library is still open.');
    repair();
  } finally { recovery.close(); }
}

const APPEARANCE_KEYS = ['theme', 'sidebarWidth', 'chatWidth', 'windowBounds'];
// A built application carries its runtime (Resources/runtime). A profile that has never had a
// Barkpark connection configured runs on it; any saved choice, cloud or local, is left alone.
let carriedRuntimeDir;
function carriedRuntime() {
  if (carriedRuntimeDir !== undefined) return carriedRuntimeDir;
  const candidates = [process.env.BARKDOWN_CARRIED_RUNTIME, app.isPackaged ? path.join(process.resourcesPath, 'runtime') : null].filter(Boolean);
  return carriedRuntimeDir = candidates.find(dir => require('./local-barkpark-source').releaseOf(dir)) || null;
}
// A new profile starts with its managed runtime on (legacy retirement R3): the runtime the
// application carries, or else the runtime folder the last configured profile chose, remembered
// for the installation. A profile that has been configured keeps its own choice.
function rememberedRuntime() {
  try { const value = appSettingsStore?.readJson('runtime.json', null); return value?.version === 1 && typeof value.source === 'string' && path.isAbsolute(value.source) && validateLocal({ source: value.source, port: 4540, pgPort: 5540 }) ? value.source : null; } catch { return null; }
}
function rememberRuntime(source) { try { if (appSettingsStore && typeof source === 'string' && path.isAbsolute(source)) appSettingsStore.writeJson('runtime.json', { version: 1, source, at: new Date().toISOString() }); } catch {} }
// A profile whose Barkpark block is all off and empty, and that the person never saved from Settings › Barkpark
// (no `decided`), counts as never configured: saving any other setting used to store that empty block, and the
// local library then stayed off for good (issue #72).
const barkparkUntouched = b => !b || (!b.decided && !b.enabled && !b.server && !b.tokenEncrypted && !b.viaCli && !b.local?.enabled);
function readSettings(source = store) { const stored = source.readJson('settings.json', {}), carried = PROFILE_MODE && barkparkUntouched(stored.barkpark) ? (carriedRuntime() || rememberedRuntime()) : null,
  saved = carried ? { ...stored, barkpark: { enabled: true, writes: true, local: { ...DEFAULT_SETTINGS.barkpark.local, enabled: true, source: carried } } } : stored, appearance = appSettingsStore?.readJson('appearance.json', profileRegistry?.load()?.appSettings || {}) || {}; return { ...DEFAULT_SETTINGS, ...saved, ...appearance, barkpark: { ...DEFAULT_SETTINGS.barkpark, ...(saved.barkpark || {}) } }; }
function writeSettings(settings) {
  const owned = { ...settings, approvals: approvalMode() };
  if (!appSettingsStore) return store.writeJson('settings.json', owned);
  const appearance = {};
  for (const key of APPEARANCE_KEYS) { appearance[key] = owned[key]; delete owned[key]; }
  store.writeJson('settings.json', owned); appSettingsStore.writeJson('appearance.json', appearance);
}
function encrypt(value) { if (!value) return null; credentialDurability.assertReady(); return safeStorage.isEncryptionAvailable() ? 'enc:' + safeStorage.encryptString(value).toString('base64') : 'plain:' + Buffer.from(value).toString('base64'); }
function decrypt(value) { if (!value) return ''; try { if (value.startsWith('enc:')) return safeStorage.decryptString(Buffer.from(value.slice(4), 'base64')); if (value.startsWith('plain:')) return Buffer.from(value.slice(6), 'base64').toString('utf8'); } catch (error) { console.warn('settings: could not decrypt', error.message); } return ''; }
function catalogSettingsKey(b) { return JSON.stringify([b.enabled, b.server, b.tokenEncrypted, b.dataset, b.workspace, b.project, b.viaCli, b.local?.enabled, b.local?.source, b.local?.port, b.local?.pgPort]); }
function paperOrigin(config) {
  return require('./paper-origin').catalogOrigin(config, profileService && readSettings().barkpark.local?.enabled ? { profileId: profileService.view().profileId, connectionProfileId: profileConnectionOwner, connection: profileConnection } : null);
}
function draftNotes(config) {
  return require('./draft-notes').createDraftNotes(ordinaryNoteOptions(config));
}
function ordinaryNoteOptions(config) {
  const origin = paperOrigin(config);
  if (origin.kind !== 'local') throw new Error('Ordinary Paper notes require this profile’s managed local library.');
  return {
    store: store.createStore(store.dir()), config, profileId: origin.profileId, paperOwner: paperNavigation.identify(config),
    assertOwned: () => { authorityOwnership?.assertOwned(); if (profileService.view().profileId !== origin.profileId) throw new Error('The note’s profile is no longer active.'); },
  };
}
// Hold each opened profile's choice in main so a settings file edit cannot change live permissions.
const approvalModes = new Map();
function bindForegroundStore(directory) {
  const root = store.init(directory);
  if (!approvalModes.has(root)) {
    const { approvals = DEFAULT_SETTINGS.approvals } = store.readJson('settings.json', {}) || {};
    approvalModes.set(root, approvals === 'none' ? 'none' : 'ask');
  }
}
function approvalMode() { return approvalModes.get(store.dir()) || 'ask'; }
function skipsApprovals() { try { return approvalMode() === 'none'; } catch { return false; } }
require('./providers/runs').setApprovalPolicy((_request, scope) => approvalModes.get(scope?.storeDir) === 'none');
function publicSettings() {
  const s = readSettings(), approvals = approvalMode();
  if (profileConnection && s.barkpark.local?.enabled) s.barkpark.local = { ...s.barkpark.local, port: Number(new URL(profileConnection.server).port) };
  return { sidebarWidth: Number.isFinite(s.sidebarWidth) ? Math.min(420, Math.max(160, s.sidebarWidth)) : 200, chatWidth: s.chatWidth, theme: s.theme, approvals, model: s.model, provider: s.provider || defaultProvider(), providerChosen: Boolean(s.provider), browser: { ...DEFAULT_SETTINGS.browser, ...(s.browser || {}), sites: { ...DEFAULT_SETTINGS.browser.sites, ...((s.browser || {}).sites || {}) }, blocking: { ...DEFAULT_SETTINGS.browser.blocking, ...((s.browser || {}).blocking || {}) } }, providerBinary: { claude: s.providerBinary?.claude || '', codex: s.providerBinary?.codex || '' }, claudeModel: s.claudeModel, codexModel: s.codexModel, providers: providerStatus(), hasApiKey: Boolean(s.apiKeyEncrypted) || Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN), apiKeyFromEnv: Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) && !s.apiKeyEncrypted, barkpark: { catalogKind: profileService && s.barkpark.local?.enabled ? 'local' : 'cloud', connectionIdentity: paperConnection.currentIdentity(), catalogGeneration, effectiveServer: s.barkpark.local?.enabled ? `http://127.0.0.1:${s.barkpark.local.port}` : s.barkpark.server, enabled: s.barkpark.enabled, server: s.barkpark.server, hasToken: Boolean(s.barkpark.tokenEncrypted), dataset: s.barkpark.dataset, writes: s.barkpark.writes, viaCli: s.barkpark.viaCli, local: s.barkpark.local || DEFAULT_SETTINGS.barkpark.local }, recentFolders: s.recentFolders, userData: store.dir(), control: { fullYolo: approvals === 'none', command: control?.command || '' } };
}
// What the MCP server and the context note need to know about Barkpark, refreshed on every save.
function localSecrets(source = store) {
  let saved = source.readJson('local-credentials.json', null);
  if (!saved) {
    saved = { password: encrypt(crypto.randomBytes(32).toString('hex')), token: encrypt('bp_admin_' + crypto.randomBytes(24).toString('base64url')) };
    source.writeJson('local-credentials.json', saved);
  }
  const value = { password: decrypt(saved.password), token: decrypt(saved.token) };
  if (!value.password || !value.token) throw new Error('Cannot unlock this local profile’s credentials.');
  return value;
}
function adoptionSecrets(source) {
  const saved = source.readJson('local-credentials.json', null);
  if (!saved) throw new Error('Legacy runtime credentials are missing; adoption will not generate replacements');
  const value = { password: decrypt(saved.password), token: decrypt(saved.token) };
  if (!value.password || !value.token) throw new Error('Cannot unlock the retained legacy runtime credentials on this machine');
  return value;
}
async function preparedLocalSecrets(source) {
  // A bound store survives foreground switches; never look up ambient store
  // ownership after the first await.
  if (!source.readJson('local-credentials.json', null)) await credentialDurability.prepare();
  return localSecrets(source);
}
function barkparkConfig() {
  const s = readSettings(), b = s.barkpark;
  if (profileService && b.viaCli) throw new Error('This profile retains a legacy CLI connection. Choose a direct server connection in Settings before accessing Barkpark.');
  if (profileService && b.local?.enabled) {
    if (!profileConnection) throw new Error('Profile runtime is not ready');
    return { ...profileConnection, enabled: b.enabled, writes: b.writes };
  }
  if (b.local?.enabled) return { server: `http://127.0.0.1:${b.local.port}`, token: localSecrets().token, workspace: 'default', project: 'default', dataset: 'production', writes: b.writes, viaCli: false, enabled: b.enabled };
  return { server: b.server, token: decrypt(b.tokenEncrypted), workspace: b.workspace, project: b.project, dataset: b.dataset, writes: b.writes, viaCli: b.viaCli, enabled: b.enabled };
}
// Why there is no Barkpark connection, in words the person and the agent can act on (issue #72).
function barkparkReason(settings) {
  const b = settings.barkpark || {};
  if (localStartupError) return `the local Barkpark failed to start: ${String(localStartupError).split('\n')[0].slice(0, 160)}`;
  if (b.local?.enabled && profileService && !profileConnection) return 'the local Barkpark is still starting';
  if (b.decided) return 'turned off in Settings › Barkpark';
  if (PROFILE_MODE && !(carriedRuntime() || rememberedRuntime())) return 'this copy of Barkdown carries no local Barkpark (the installed app does; a launch from source needs BARKDOWN_CARRIED_RUNTIME)';
  return 'not set up yet: Settings › Barkpark';
}
function syncBarkparkEnv() {
  let c; try { c = barkparkConfig(); } catch { c = { enabled: false }; }
  process.env.BARKDOWN_BP_TOKEN = c.token || '';
  const connected = Boolean(c.enabled && (c.viaCli || c.server));
  let reason; if (!connected) { try { reason = barkparkReason(readSettings()); } catch { reason = 'see Settings › Barkpark'; } }
  store.writeJson('barkpark.json', { ...c, token: undefined, hasToken: Boolean(c.token), ...(connected ? {} : { reason }) });
}
function emitLocalStatus(status) { if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('barkpark:localStatus', status); }
function localStatus() { if (profilePool) return profilePool.status().find(s => s.profileId === profileService.view().profileId) || { phase: localStartupError ? 'failed' : 'stopped', error: localStartupError }; return localRuntime?.status() || { phase: localStartupError ? 'failed' : 'stopped', attempts: 0, error: localStartupError }; }
function reconcileLocal() {
  if (profileService) {
    localTransition = localTransition.catch(() => {}).then(async () => {
      const profileId = profileService.view().profileId, s = readSettings();
      const result = s.barkpark.local?.enabled ? await profilePool.select(profileId, { source: s.barkpark.local.source, writes: Boolean(s.barkpark.writes) }) : await profilePool.selectWithoutRuntime(profileId);
      if (runtimeReadyHook && result.connection?.server) await runtimeReadyHook(profileId, result.connection).catch(error => console.error(`[recovery] launch check failed: ${error.message}`));
      if (s.barkpark.local?.enabled && s.barkpark.local.source) rememberRuntime(s.barkpark.local.source);
      profileConnection = result.connection; profileConnectionOwner = result.profileId; localStartupError = null; syncBarkparkEnv(); emitLocalStatus(localStatus());
      // Sync (P4 slice 6, #7): the profile's own runtime is ready, so its cloud sync can run.
      if (result.connection?.server) syncService(result.profileId)?.resume();
    }).catch(error => { localStartupError = error.message; try { syncBarkparkEnv(); } catch {} emitLocalStatus(localStatus()); throw error; });
    return localTransition;
  }
  const desired = readSettings().barkpark.local;
  if (localRuntime && (!desired?.enabled || JSON.stringify(desired) !== localConfigKey)) localRuntime.abort?.abort();
  localTransition = localTransition.catch(() => {}).then(async () => {
    localStartupError = null;
    const config = readSettings().barkpark.local;
    const key = config?.enabled ? JSON.stringify(config) : '';
    if (key === localConfigKey && localRuntime) return;
    await localRuntime?.stop(); localRuntime = null; localConfigKey = '';
    if (!key) return;
    const source = store.createStore(store.dir());
    const driver = new SourceDriver(config, path.join(source.dir(), 'local-barkpark', 'default'), await preparedLocalSecrets(source));
    localRuntime = new LocalBarkpark(driver); localConfigKey = key;
    localRuntime.on('status', status => emitLocalStatus(status));
    await localRuntime.start();
  }).catch(error => { localStartupError = error.message; try { syncBarkparkEnv(); } catch {} emitLocalStatus(localStatus()); throw error; });
  return localTransition;
}

// ---------- cloud sync (P4, #7) ----------
// One sync service per profile (main/sync-service.js): its cloud connection, its runner and the
// conflict card's choices. A runner runs only while its profile is in front and that profile's
// own runtime is ready; otherwise `local()` is null and the run reports `off`.
const syncServices = new Map();
function syncLocal(profileId) {
  if (!profileService || profileService.view().profileId !== profileId || profileConnectionOwner !== profileId || !profileConnection?.server) return null;
  if (!readSettings().barkpark.local?.enabled) return null;
  const connection = profileConnection;
  return {
    server: connection.server, token: connection.token, workspace: 'default', project: 'default', dataset: connection.dataset || 'production',
    assertOwned: async () => { authorityOwnership?.assertOwned(); return profileConnection === connection && profileService.view().profileId === profileId; },
  };
}
function syncService(profileId = profileService?.view().profileId) {
  if (!profileService || !profileRegistry || !profileId) return null;
  if (!syncServices.has(profileId)) {
    syncServices.set(profileId, require('./sync-service').createSyncService({
      store: () => store.createStore(profileRegistry.storeFor(profileId).storeDir, { create: false }),
      profileId: () => profileId, local: () => syncLocal(profileId),
      encrypt: credentialDurability.encryptSyncToken, decrypt, prepareSecrets: credentialDurability.prepare,
      onStatus: status => { if (profileService?.view().profileId === profileId && win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('sync:changed', status); },
    }));
  }
  return syncServices.get(profileId);
}
// The system's hint that the network or the machine is back: a runner that is offline tries at once.
function syncOnline() { if (updateRestart.busy()) return; for (const service of syncServices.values()) service.online(); }

// ---------- window ----------
let shellFallbackNoticeShown = false;
function showShellFallbackNotice(window) {
  if (shellFallbackNoticeShown || shellEnvironment.status().source === 'off') return;
  shellEnvironment.hydrate().then(({ fallbackToSh }) => {
    if (!fallbackToSh || shellFallbackNoticeShown || window.isDestroyed() || localQuitting) return;
    shellFallbackNoticeShown = true;
    return dialog.showMessageBox(window, {
      type: 'warning',
      title: 'Login shell unavailable',
      message: 'Barkdown is using /bin/sh to find command-line tools.',
      detail: 'Barkdown couldn’t read your usual shell, so some tools may be missing. Check that your login shell opens in Terminal, then restart Barkdown.',
      buttons: ['OK'],
    });
  }).catch(error => console.error(`[shell-env] Could not show fallback notice: ${error.message}`));
}
function createWindow() {
  const settings = readSettings();
  const bounds = settings.windowBounds || { width: 1440, height: 900 };
  win = new BrowserWindow({
    ...bounds, minWidth: 720, minHeight: 520, show: false, backgroundColor: '#191b18', title: 'Barkdown',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false, webviewTag: true, spellcheck: true },
  });
  // Paper owns Ctrl+, for subscript. Let the renderer route this chord by focus;
  // otherwise the native Settings accelerator also fires after the editor handles it.
  // Other keys (and website guests, which have their own webContents) keep the menu.
  win.webContents.on('before-input-event', (_event, input) => {
    win.webContents.setIgnoreMenuShortcuts(Boolean(input.control && !input.meta && !input.alt && !input.shift && input.key === ','));
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  // An unattended test run (the schedule under launchd) gets no foreground activation, and focus-dependent
  // steps — IME composition, a double-click — behave differently; the tick asks for it explicitly.
  win.once('ready-to-show', () => {
    win.show();
    if (process.env.BARKDOWN_TEST_FOREGROUND === '1') { app.focus({ steal: true }); win.focus(); }
    showShellFallbackNotice(win);
  });
  win.on('closed', () => { win = null; });
  win.on('close', event => { const s = readSettings(); s.windowBounds = win.getBounds(); writeSettings(s); if (localQuitDone) return; if (process.platform === 'darwin') windowLeave.closing(event); else { event.preventDefault(); app.quit(); } });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  if (DEV) win.webContents.openDevTools({ mode: 'detach' });
  // Website tabs use <webview>, sandboxed, in the profile's own partition; browser-session.js gives that
  // partition a browser's manners (C089): Chrome's user agent, permissions asked once per site, popups as
  // child windows, new-tab links as tabs beside.
  win.webContents.on('will-attach-webview', (_event, preferences, params) => {
    // The renderer only says whether this is a tab the agent opened; main decides from its settings whether
    // such a tab runs in the private partition (logged-out mode: in memory, no sessions) or the profile's.
    const agentTab = /-agent$/.test(String(params.partition || ''));
    const loggedOut = Boolean(({ ...DEFAULT_SETTINGS.browser, ...(readSettings().browser || {}) }).loggedOut);
    const partition = browserSession(agentTab && loggedOut ? 'private' : null).partition;
    preferences.partition = partition; params.partition = partition;
    preferences.nodeIntegration = false; preferences.contextIsolation = true; preferences.sandbox = true;
    delete preferences.preload;
  });
  win.webContents.on('did-attach-webview', (_event, contents) => { browserSession().attach(contents); });
}
// The browser session of the selected profile, configured once per partition.
const browserSessions = new Map(), permissionPrompts = new Map(), downloadsSeen = new Map();
function browserSession(kind = null) {
  const base = profileService ? `barkdown-web-${profileService.view().profileId}` : 'barkdown-web';
  const partition = kind === 'private' ? `${base}-private` : `persist:${base}`;
  if (!browserSessions.has(partition)) {
    browserSessions.set(partition, require('./browser-session').createBrowserSession({ session: session.fromPartition(partition), partition, store, log: line => console.error(line),
      parentWindow: () => win,
      downloads: process.env.BARKDOWN_DOWNLOADS_DIR || app.getPath('downloads'),
      onDownload: detail => { downloadsSeen.set(detail.id, detail); win?.webContents.send('browser:download', detail); },
      onShortcut: detail => win?.webContents.send('browser:shortcut', detail),
      onContextMenu: detail => win?.webContents.send('browser:context-menu', detail),
      openBeside: detail => win?.webContents.send('browser:open-beside', detail),
      // The person answers in the window; a closed window or no answer within two minutes is a refusal.
      ask: request => new Promise(resolve => {
        if (!win) return resolve('deny');
        const id = require('node:crypto').randomUUID();
        const timer = setTimeout(() => { permissionPrompts.delete(id); resolve('deny'); }, 120000);
        permissionPrompts.set(id, decision => { clearTimeout(timer); permissionPrompts.delete(id); resolve(decision); });
        win.webContents.send('browser:permission', { id, ...request });
      }) }));
  }
  applyBlocking().catch(error => console.error('[browser] blocking: ' + error.message));
  return browserSessions.get(partition);
}
// The browser the agents use (C089 slice B): tool semantics over the chat's tabs, and the bridge each
// run's MCP child reaches them through. Both made once, on first use.
let browserToolsInstance = null, browserBridgeInstance = null;
const pausePrompts = new Map();
function browserTools() { return browserToolsInstance ||= require('./browser-tools').createBrowserTools({ webContentsFromId: id => require('electron').webContents.fromId(id), send: (channel, detail) => win?.webContents.send(channel, detail), log: line => console.error(line),
  policy: () => ({ ...DEFAULT_SETTINGS.browser, ...(readSettings().browser || {}) }),
  // The person answers in the window; no answer within five minutes, or no window, is a refusal.
  ask: request => new Promise(resolve => {
    if (!win) return resolve(false);
    const id = require('node:crypto').randomUUID();
    const timer = setTimeout(() => { pausePrompts.delete(id); resolve(false); }, 300000);
    pausePrompts.set(id, decision => { clearTimeout(timer); pausePrompts.delete(id); resolve(decision === 'allow'); });
    win.webContents.send('browser:pause', { id, ...request });
  }) }); }
// The assistant's `app` tool rides the same private bridge as its browser tools; the control gate decides (C094).
const assistantOwnership = require('./assistant-owner').createAssistantOwner({ service: () => profileService, gate: () => profileGate });
function browserBridge() { return browserBridgeInstance ||= require('./browser-tools').createBrowserBridge({ call: (tool, args) => tool === 'app' || tool === 'app_commands' ? appTool(tool, args) : browserTools().call(tool, args) }, { log: line => console.error(line), withOwner: assistantOwnership.run }); }
function browserSpecFor(chatId, owner = assistantOwnership.capture()) { return browserBridge().serverSpec(chatId, owner); }
// ---- Barkdown controlling itself (C094): the `barkdown` CLI and the assistant's `app` tool, one gate (control.js).
let control = null;
const controlWaiting = new Map();
function toWindow(command, args, timeoutMs = 30000, context = {}) {
  return new Promise((resolve, reject) => {
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return reject(Object.assign(new Error('Barkdown has no window open yet.'), { code: 'not_ready' }));
    const id = crypto.randomUUID();
    const timer = setTimeout(() => { controlWaiting.delete(id); reject(Object.assign(new Error(`The window did not finish "${command}" within ${Math.round(timeoutMs / 1000)} s.`), { code: 'timeout' })); }, timeoutMs);
    controlWaiting.set(id, answer => { clearTimeout(timer); controlWaiting.delete(id); if (answer.ok) resolve(answer.result); else reject(Object.assign(new Error(answer.error || 'failed'), { code: answer.code || 'failed' })); });
    win.webContents.send('control:invoke', { id, command, args, context });
  });
}
const ownedProfile = what => { if (!profileService || !portable || !migrationSwitch) throw Object.assign(new Error(`${what} needs an owned profile.`), { code: 'failed' }); return profileService.view().profileId; };
const signInProvider = provider => { if (!['claude', 'codex'].includes(provider)) throw Object.assign(new Error('provider is claude or codex: the API key is set in Settings › Assistant, by a person'), { code: 'usage' }); return provider; };
const dotted = (value, key) => String(key).split('.').reduce((at, part) => (at && typeof at === 'object' ? at[part] : undefined), value);
function startControl() {
  control = require('./control').createControl({ userDataDir: app.getPath('userData'), appVersion: app.getVersion(), fullYolo: skipsApprovals, cliLibrary: () => { const b = readSettings().barkpark || {}; return Boolean(b.viaCli) && !b.local?.enabled; }, toWindow, docChannel: require('./doc-channel'), log: line => console.error(line), mainHandlers: {
    status: async () => {
      const settings = readSettings(), approvals = approvalMode();
      return { app: 'Barkdown', version: app.getVersion(), pid: process.pid, platform: process.platform, userData: app.getPath('userData'), fullYolo: approvals === 'none', approvals, provider: settings.provider || defaultProvider(), profile: profileService ? (profileRegistry.load().profiles.find(p => p.id === profileService.view().profileId)?.name || profileService.view().profileId) : null, library: localStatus().phase || 'unknown', window: await toWindow('window.summary', {}, 5000).catch(() => null) };
    },
    'settings.get': ({ key }) => { const { providers, userData, ...settings } = publicSettings(); if (!key) return settings; const value = dotted(settings, key); if (value === undefined) throw Object.assign(new Error(`There is no setting "${key}". Run "barkdown settings get" to see them.`), { code: 'usage' }); return value; },
    'profile.list': () => profileService ? profileRegistry.load().profiles.map(p => ({ id: p.id, name: p.name, selected: p.id === profileService.view().profileId })) : [],
    'library.status': () => { const b = readSettings().barkpark, status = localStatus(); return { enabled: Boolean(b.enabled), kind: b.local?.enabled ? 'local' : b.viaCli ? 'cli' : b.server ? 'server' : 'none', phase: status.phase || null, error: status.error || null, ...(b.enabled ? {} : { reason: barkparkReason(readSettings()) }) }; },
    'provider.status': () => providerStatus(),
    'updates.status': () => updates ? updates.status() : { state: 'unavailable' },
    // C095: profiles carried between machines, the Paper switch, provider sign-in.
    'profile.portable': () => { const profileId = ownedProfile('Export and import'); return { export: portable.outcome(profileId), unfinishedImports: portable.interruptedImports() }; },
    'profile.discard': ({ profile }) => { ownedProfile('Export and import'); const list = portable.interruptedImports(), ref = String(profile).trim().toLowerCase(); const found = list.find(p => p.profileId === profile) || list.find(p => String(p.name).toLowerCase() === ref); if (!found) throw Object.assign(new Error(`"${profile}" is not an unfinished import. See: barkdown profile portable`), { code: 'not_found' }); return portable.discardImport(found.profileId); },
    'paper.status': async () => { const profileId = ownedProfile('The Paper switch'); const value = await migrationSwitch.status(profileId); const selection = value?.selection || {}; return { status: selection.status || 'none', changed: (selection.divergence?.details || []).map(c => ({ id: c.id, title: c.title || null, kind: c.kind, what: c.what, decided: c.reconciled?.action || null })), reconcileFirst: Boolean(selection.reconciliationRequired && !selection.divergence?.reconciled), retained: value?.retainedDir || null }; },
    'paper.compare': async ({ note }) => { const profileId = ownedProfile('The Paper switch'), listed = (await migrationSwitch.status(profileId))?.selection?.divergence?.details || []; const view = listed.some(c => c.id === note) ? await migrationSwitch.changedPaper(profileId, String(note)) : null; if (!view) throw Object.assign(new Error(`"${note}" is not a Paper changed after the switch. See: barkdown paper status`), { code: 'not_found' }); return { id: view.id, kind: view.kind, before: view.before?.markdown ?? null, after: view.after?.markdown ?? null, afterRev: view.after?.rev ?? null }; },
    'paper.reconcile': async ({ note, action }) => { if (!['keep', 'restore'].includes(action)) throw Object.assign(new Error('action is keep or restore'), { code: 'usage' }); const profileId = ownedProfile('The Paper switch'), listed = (await migrationSwitch.status(profileId))?.selection?.divergence?.details || []; if (!listed.some(c => c.id === note)) throw Object.assign(new Error(`"${note}" is not a Paper changed after the switch. See: barkdown paper status`), { code: 'not_found' }); await migrationSwitch.reconcilePaper(profileId, String(note), action); return { id: note, action, text: action === 'restore' ? 'The staged text is restored on Paper as a new revision.' : 'Kept as on Paper.' }; },
    'provider.check': ({ provider }) => loginService().check(signInProvider(provider)),
    'provider.login': async ({ provider, wait }) => {
      const name = signInProvider(provider); let view = await loginService().start(name);
      if (wait) { const until = Date.now() + 5.5 * 60 * 1000; while (['starting', 'waiting'].includes(view.state) && Date.now() < until) { await new Promise(resolve => setTimeout(resolve, 500)); view = loginService().status(name); } }
      return { ...view, text: ['starting', 'waiting'].includes(view.state) ? `The ${name === 'claude' ? 'Claude Code' : 'Codex'} sign-in is open in the browser: a person finishes it there. Check with: barkdown provider check ${name}` : `Sign-in ${view.state}.` };
    },
    'provider.cancel': async ({ provider }) => { const name = signInProvider(provider), view = loginService().status(name); if (!['starting', 'waiting', 'checking'].includes(view.state)) return { ...view, text: 'No sign-in is in progress.' }; return loginService().cancel(name, view.id); },
  } });
  Object.assign(process.env, control.env()); // the app's terminal tabs find the command and the app through these
  require('./doc-channel').open(control.socketPath); // the dev app's document reads for agents; never in a packaged build
}
async function appTool(tool, args = {}) {
  if (!control) throw new Error('Barkdown is still starting.');
  if (tool === 'app_commands') return control.invoke('commands', args.group ? { group: args.group } : {}, 'assistant');
  return control.invoke(args.command, args.args && typeof args.args === 'object' ? args.args : {}, 'assistant', { chatId: args.chatId, profileOwner: args.profileOwner });
}
// Every run, whichever path starts it, gets the browser server for its chat.
agent.useBrowser((chatId, scope) => browserSpecFor(chatId, assistantOwnership.capture(scope.profileId)));
// Ads and trackers (C089 E): Ghostery's engine over EasyList and friends decides what a request is; Barkdown's
// own hook on each browser partition decides what to do — nothing on a site the person allowed, nothing to
// the page itself, a cancel for the rest, counted per tab for the shield. The engine is built once from the
// prebuilt lists (cached under userData) or, for tests, from a filter file in BARKDOWN_BLOCKLIST.
let blockerPromise = null, blockerState = { enabled: true, ready: false, source: null, updatedAt: null, error: null }, blockedCounts = new Map();
const blockingSessions = new Set();
const blockingPolicy = () => ({ ...DEFAULT_SETTINGS.browser.blocking, ...((readSettings().browser || {}).blocking || {}) });
function blocker() {
  return blockerPromise ||= (async () => {
    const { ElectronBlocker } = require('@ghostery/adblocker-electron');
    let engine;
    if (process.env.BARKDOWN_BLOCKLIST) { engine = ElectronBlocker.parse(fs.readFileSync(process.env.BARKDOWN_BLOCKLIST, 'utf8')); blockerState.source = 'list'; }
    else { const cache = path.join(app.getPath('userData'), 'adblocker-engine.bin'); engine = await ElectronBlocker.fromPrebuiltAdsAndTracking(fetch, { path: cache, read: fs.promises.readFile, write: fs.promises.writeFile }); blockerState.source = 'prebuilt'; }
    blockerState.ready = true; blockerState.updatedAt = new Date().toISOString(); blockerState.error = null;
    return engine;
  })().catch(error => { blockerState.error = error.message; blockerPromise = null; throw error; });
}
const hostOfUrl = url => { try { return new URL(url).hostname.toLowerCase(); } catch { return ''; } };
// The shield counts per page: a tab's count starts again when its main frame navigates. Kept here, where the
// navigation and the blocked requests arrive in order; the tab only shows it (and asks for it once its page is
// ready, since what was blocked before then reached a view that could not yet name itself).
function countFrom(id) {
  if (blockedCounts.has(id)) return;
  blockedCounts.set(id, 0);
  const contents = require('electron').webContents.fromId(id); if (!contents) return;
  contents.on('did-start-navigation', (_e, _url, inPlace, mainFrame) => { if (!mainFrame || inPlace) return; blockedCounts.set(id, 0); win?.webContents.send('browser:blocked', { webContentsId: id, count: 0 }); });
  contents.once('destroyed', () => blockedCounts.delete(id));
}
function attachBlocking(ses) {
  if (blockingSessions.has(ses)) return; blockingSessions.add(ses);
  ses.webRequest.onBeforeRequest((details, callback) => {
    const policy = blockingPolicy();
    if (!policy.enabled || details.resourceType === 'mainFrame') return callback({});
    // Allow entries read like the assistant's allowed sites: '*.host', 'https://host/' and 'host:port' all match.
    const page = details.initiator || details.referrer || '';
    if (hostOfUrl(page) && require('./browser-tools').siteAllowed({ mode: 'list', list: policy.allow || [] }, page)) return callback({});
    blocker().then(engine => {
      const { fromElectronDetails } = require('@ghostery/adblocker-electron');
      const { match } = engine.match(fromElectronDetails(details));
      if (!match) return callback({});
      const id = details.webContentsId; if (id) { countFrom(id); const count = blockedCounts.get(id) + 1; blockedCounts.set(id, count); win?.webContents.send('browser:blocked', { webContentsId: id, count }); }
      callback({ cancel: true });
    }, () => callback({}));
  });
}
async function applyBlocking() { blockerState.enabled = blockingPolicy().enabled !== false; for (const s of browserSessions.values()) attachBlocking(session.fromPartition(s.partition)); if (blockerState.enabled) await blocker(); }
// Address-bar suggestions read the imported places once per file change, not per keystroke.
let placesCache = null;
function places() {
  const file = store.filePath(require('./chrome-import').PLACES_FILE);
  let mtime = 0; try { mtime = fs.statSync(file).mtimeMs; } catch { placesCache = null; return null; }
  if (!placesCache || placesCache.file !== file || placesCache.mtime !== mtime) { const value = store.readJson(require('./chrome-import').PLACES_FILE, null); placesCache = { file, mtime, value: value?.version === 1 ? value : null }; }
  return placesCache.value;
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    { label: 'File', submenu: [
      { label: 'New chat', accelerator: 'CmdOrCtrl+N', click: () => win?.webContents.send('menu', 'new-chat') },
      { label: 'New document', accelerator: 'CmdOrCtrl+Shift+N', click: () => win?.webContents.send('menu', 'new-document') },
      { label: 'Quick open…', accelerator: 'CmdOrCtrl+K', click: () => win?.webContents.send('menu', 'palette') },
      // Ctrl+W closes the active work tab, never the window: the window-menu 'close' role used to own it.
      { label: 'Close tab', accelerator: 'CmdOrCtrl+W', click: () => win?.webContents.send('menu', 'close-tab') },
      { type: 'separator' },
      { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => win?.webContents.send('menu', 'settings') },
      { type: 'separator' },
      isMac ? { role: 'close', accelerator: 'CmdOrCtrl+Shift+W' } : { role: 'quit' },
    ] },
    { role: 'editMenu' },
    { label: 'View', submenu: [{ label: 'Reload', accelerator: 'CmdOrCtrl+R', click: (_item, focused) => { if (focused && focused !== win) focused.webContents.reload(); else windowLeave.reload(); } }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, ...(isMac ? [{ type: 'separator' }, { role: 'front' }] : [])] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- ipc ----------
const noteMutationChannels = new Set([
  'state:save', 'state:command', 'attachments:save',
  'docs:agentEdit', 'docs:undoAgentEdit', 'docs:create', 'docs:save', 'docs:delete', 'docs:restore', 'docs:proposal', 'docs:resolvePaperProposal',
  'barkpark:createNote', 'barkpark:createNoteWith', 'barkpark:deleteNote', 'barkpark:checkDeletion', 'barkpark:recoverNote',
  'barkpark:applyOps', 'barkpark:uploadMedia', 'barkpark:publish', 'barkpark:patchTitle', 'barkpark:import', 'barkpark:importMarkdownNote', 'sync:resolve',
]);
function handle(channel, fn, unowned = false) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) throw new Error('Only the main application window may use this request');
      const execute = async () => {
        authorityOwnership?.assertOwned();
        if (readSettings().barkpark.local?.enabled && /^barkpark:(bundle|list|get|search|createNote|createNoteWith|deletedNotes|deleteNote|checkDeletion|recoverNote|backlinks|related|history|applyOps|uploadMedia|publish|patchTitle|import|importMarkdownChoose|importMarkdownNote|exportNote|exportTree)$/.test(channel)) { await localTransition; await localRuntime?.ready(); }
        authorityOwnership?.assertOwned();
        return noteMutationChannels.has(channel) ? documents.writer.run(channel, () => fn(...args)) : fn(...args);
      };
      if (profileService && !unowned) {
        const envelope = args.shift();
        if (!envelope || !Array.isArray(envelope.args)) throw new Error('Profile request owner required');
        args = envelope.args;
        return { ok: true, value: await profileGate.request(envelope.owner, () => preparationForeground ? preparationForeground.run(envelope.owner.profileId, channel, execute) : execute()) };
      }
      return { ok: true, value: await execute() }; } catch (error) { return { ok: false, error: error.message || String(error), code: error.code, ...(error.refused === true ? { refused: true } : {}), diagnostic: error.diagnostic, authProvider: error.authProvider }; }
  });
}

function registerIpc() {
  if (goalService) require('./goal-service').registerGoalIpc({ register: handle, service: goalService, profiles: profileService });
  // An import that did not finish is listed, never opened (profile-portable.js).
  handle('profiles:status', () => {
    if (!profileService) return { enabled: false };
    const interrupted = new Map((portable?.interruptedImports() || []).map(entry => [entry.profileId, entry]));
    return { ...profileService.view(), profiles: profileRegistry.load().profiles.map(p => interrupted.has(p.id) ? { ...p, interruptedImport: interrupted.get(p.id) } : p), enabled: true };
  }, true);
  handle('profiles:create', name => profileRegistry.createProfile({ name }));
  handle('profiles:select', async ({ owner, profileId }) => {
    if (!profileService) throw new Error('Profiles are unavailable in a legacy launch');
    if (portable?.isIncomplete(profileId)) throw Object.assign(new Error('This profile is an import that did not finish. Discard it or import again from Settings.'), { code: 'portable_incomplete' });
    return profileGate.select(owner, profileId, async () => {
      browserToolsInstance?.clearInventory();
      bindForegroundStore(profileRegistry.storeFor(profileId).storeDir);
      documents.loadAll({ seed: false });
      await reconcileLocal();
    }, async () => {
      await checkProfileWriterBeforeSwitch(profileId);
      await terminal.stopAll(owner.profileId);
    });
  }, true);
  handle('settings:get', async () => { await providerDiscovery.initialize(); return publicSettings(); });
  handle('settings:setApprovals', mode => {
    if (mode !== 'none' && mode !== 'ask') throw new Error('Choose No approvals or Ask first.');
    store.writeJson('settings.json', { ...store.readJson('settings.json', {}), approvals: mode });
    approvalModes.set(store.dir(), mode);
    return publicSettings();
  });
  handle('settings:set', async patch => {
    if (Object.hasOwn(patch, 'approvals')) throw new Error('The approval mode can only be changed in the Barkdown window.');
    if (patch.apiKey || patch.barkpark?.token || patch.barkpark?.local?.enabled) await credentialDurability.prepare();
    const s = readSettings();
    const previousCatalog = catalogSettingsKey(s.barkpark);
    if (Number.isFinite(patch.sidebarWidth)) s.sidebarWidth = Math.min(420, Math.max(160, Math.round(patch.sidebarWidth)));
    if (patch.chatWidth != null) s.chatWidth = patch.chatWidth;
    if (patch.theme) s.theme = patch.theme;
    if (patch.browser && typeof patch.browser === 'object') { s.browser = { ...DEFAULT_SETTINGS.browser, ...(s.browser || {}), ...patch.browser, sites: { ...DEFAULT_SETTINGS.browser.sites, ...((s.browser || {}).sites || {}), ...(patch.browser.sites || {}) }, blocking: { ...DEFAULT_SETTINGS.browser.blocking, ...((s.browser || {}).blocking || {}), ...(patch.browser.blocking || {}) } }; setImmediate(() => applyBlocking().catch(error => console.error('[browser] blocking: ' + error.message))); }
    if (patch.model) s.model = patch.model;
    if (patch.provider !== undefined) s.provider = patch.provider || null;
    if (patch.claudeModel !== undefined) s.claudeModel = patch.claudeModel;
    if (patch.codexModel !== undefined) s.codexModel = patch.codexModel;
    if (patch.providerBinary) {
      s.providerBinary = { ...(s.providerBinary || {}) };
      for (const provider of ['claude', 'codex']) if (patch.providerBinary[provider] !== undefined) {
        const value = String(patch.providerBinary[provider] || '').trim();
        if (value && !path.isAbsolute(value)) throw new Error(`The ${provider === 'claude' ? 'Claude Code' : 'Codex'} path must be absolute`);
        s.providerBinary[provider] = value;
      }
    }
    if (patch.apiKey !== undefined) s.apiKeyEncrypted = patch.apiKey ? encrypt(patch.apiKey) : null;
    if (patch.barkpark) {
      const b = patch.barkpark;
      s.barkpark.decided = true; // the person saved Barkpark's settings: on or off, it is their choice from here
      if (profileService && b.viaCli) throw new Error('Profiles require an explicit server connection; shared CLI routing is unavailable');
      if (b.local) {
        const config = { ...DEFAULT_SETTINGS.barkpark.local, ...s.barkpark.local, ...b.local };
        if (config.enabled) { validateLocal(config); if (profileService) rememberRuntime(config.source); }
        s.barkpark.local = config;
      }
      // Never carry a previous tenant across a connection change, or
      // combine a partial settings update with the other tenant's project.
      if (b.workspace !== undefined || b.project !== undefined || b.token !== undefined ||
          ['server', 'dataset', 'viaCli'].some(key => b[key] != null && b[key] !== s.barkpark[key])) {
        delete s.barkpark.workspace;
        delete s.barkpark.project;
        if (require('./paper-view').scoped(b)) {
          s.barkpark.workspace = b.workspace;
          s.barkpark.project = b.project;
        }
      }
      if (b.enabled != null) s.barkpark.enabled = b.enabled;
      if (b.server != null) s.barkpark.server = b.server;
      if (b.dataset != null) s.barkpark.dataset = b.dataset;
      if (b.writes != null) s.barkpark.writes = b.writes;
      if (b.viaCli != null) s.barkpark.viaCli = b.viaCli;
      if (b.token !== undefined) s.barkpark.tokenEncrypted = b.token ? encrypt(b.token) : null;
    }
    if (patch.recentFolder) s.recentFolders = [patch.recentFolder, ...s.recentFolders.filter(f => f !== patch.recentFolder)].slice(0, 8);
    writeSettings(s);
    if (previousCatalog !== catalogSettingsKey(s.barkpark)) catalogGeneration++;
    if (!profileService) syncBarkparkEnv();
    if (profileService) await reconcileLocal();
    else reconcileLocal().catch(error => console.warn('Local Barkpark:', error.message));
    return publicSettings();
  });
  handle('app:pickFolder', async () => { const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] }); return r.canceled ? null : r.filePaths[0]; });
  const draftStores = new Map();
  const paperDrafts = (selectedId = null) => {
    if (!profileService) throw new Error('Paper draft recovery requires an owned profile.');
    const profileId = selectedId || profileService.view().profileId, root = profileRegistry.storeFor(profileId).storeDir;
    if (!draftStores.has(profileId)) draftStores.set(profileId, { root, drafts: require('./paper-draft-store').createPaperDraftStore({ store: store.createStore(root, { create: false }), profileId }) });
    const entry = draftStores.get(profileId);
    if (entry.root !== root) throw new Error('Paper draft profile root changed.');
    return entry.drafts;
  };
  handle('paperDrafts:retain', ({ token, draft }) => paperDrafts().retain(token, draft));
  handle('paperDrafts:list', input => { unsavedWords().adopt(input?.run); return paperDrafts().list(); });
  // Words a save could not deliver (A3); when a reopened note names them: main/paper-unsaved.js.
  const unsavedWords = (selectedId = null) => {
    const profileId = selectedId || profileService.view().profileId;
    return createUnsavedWords({ store: store.createStore(profileRegistry.storeFor(profileId).storeDir, { create: false }), profileId, readDraft: key => paperDrafts(profileId).read(key),
      retain: ({ id, paperOwner, draft }) => { const drafts = paperDrafts(profileId); return drafts.retain(drafts.open({ id, paperOwner }), draft); } });
  };
  handle('paperDrafts:markUnsaved', input => unsavedWords().mark(input));
  handle('paperDrafts:clearUnsaved', input => unsavedWords().clear(input));
  handle('paperDrafts:hold', input => unsavedWords().hold(input));
  handle('paperDrafts:letGo', input => unsavedWords().letGo(input));
  handle('paperDrafts:unsaved', input => unsavedWords().find(input));
  handle('paperDrafts:read', key => paperDrafts().read(key));
  // Cloud sync (P4 slices 3 and 6, #7): connect the profile to a cloud library, its runner's status, and the
  // conflict card, which reads and settles what the push kept in conflict (main/sync-service.js). A choice runs
  // inside the runner's `exclusive()`, so it never interleaves with a run.
  handle('sync:status', () => syncService()?.status() ?? { configured: false });
  handle('sync:conflict', ({ type, id }) => syncService()?.conflict(type, id) ?? null);
  handle('sync:conflicts', () => syncService()?.conflicts() ?? []);
  handle('sync:resolve', ({ key, choice }) => syncService()?.resolve(key, choice) ?? { ok: false, code: 'gone', message: 'Sync is not set up for this library.' });
  handle('sync:connect', input => syncService()?.connect(input) ?? { ok: false, code: 'unavailable', field: null, message: 'Cloud sync needs this profile’s own library on this computer.' });
  handle('sync:disconnect', () => syncService()?.disconnect() ?? { ok: true, status: { configured: false } });
  handle('sync:runNow', () => syncService()?.runNow() ?? { configured: false });
  handle('sync:online', () => { syncOnline(); return true; });
  handle('paperDrafts:copy', async ({ key, format }) => {
    if (!['text', 'record'].includes(format)) throw new Error('Unknown retained-draft copy format.');
    const record = paperDrafts().read(key), snapshot = record.content.draft.snapshot;
    const text = format === 'record' ? JSON.stringify(record, null, 2) : snapshot.mode === 'markdown' ? snapshot.raw_source : require('../shared/portabledoc').blocksToMarkdown(snapshot.blocks);
    await clipboard.writeText(text); return true; // asynchronous since Electron 44
  });
  if (profileService) {
    const writerState = profileId => require('./writer-admission').controller(store.createStore(profileRegistry.storeFor(profileId).storeDir, { create: false })).inspect();
    const preparationStatus = profileId => {
      const record = preparation?.inspect(profileId), restartRequired = profileService.launchAdmission.requiresRestart(profileId);
      const readOnly = writerState(profileId).phase !== 'open' || record?.phase === 'reopening' ||
        record?.phase === 'aborted' && profileService.launchAdmission.isClosed(profileId);
      // A completed outcome is said until the person dismisses it, not at every launch.
      let dismissed = false; try { dismissed = Boolean(record?.id) && store.createStore(profileRegistry.storeFor(profileId).storeDir, { create: false }).readJson('preparation-notice.json', null)?.dismissed === record.id; } catch {}
      return { record, readOnly: Boolean(readOnly), restartRequired, dismissed, exportOutcome: portable?.outcome(profileId) || null };
    };
    preparationForeground = require('./preparation-foreground').createPreparationForeground({ isClosed: profileId => preparationStatus(profileId).readOnly });
    const bridge = require('./preparation-bridge').createPreparationBridge({ profiles: profileService, foreground: preparationForeground,
      webContents: () => win?.webContents, draftsFor: paperDrafts, unsavedFor: unsavedWords, writerState });
    preparation = require('./profile-preparation').createProfilePreparation({ registry: profileRegistry, profiles: profileService, goals: goalService, checkpoint: (phase, detail) => console.error(`[preparation] ${phase}`),
      freezeForeground: bridge.freeze, drainForeground: preparationForeground.drain, drainTerminals: profileId => terminal.stopAll(profileId) });
    const { createUpdateReady, createWorking } = require('./update-ready');
    updateReady = createUpdateReady({ profileId: () => profileService.view().profileId, paused: profileId => preparationStatus(profileId).readOnly, settlement: quitSettlement, check: bridge.check,
      working: createWorking({ runs: require('./providers/runs').runs, profiles: profileService, goals: goalService, syncs: () => syncServices.values(), importing: () => Boolean(markdownImportIpc?.busy()), moving: () => Boolean(portable?.busy()) }) });
    handle('preparation:prepare', () => preparation.prepare(profileService.view().profileId));
    handle('preparation:abort', () => preparation.abort(profileService.view().profileId));
    handle('preparation:reply', bridge.reply);
    handle('preparation:retain', bridge.retain);
    handle('preparation:saveView', bridge.saveView);
    handle('preparation:status', () => preparationStatus(profileService.view().profileId));
    handle('preparation:dismiss', () => {
      const profileId = profileService.view().profileId, current = preparationStatus(profileId);
      if (!current.record || current.record.phase !== 'aborted' || current.readOnly) throw new Error('Only a completed outcome can be dismissed.');
      store.createStore(profileRegistry.storeFor(profileId).storeDir, { create: false }).writeJson('preparation-notice.json', { version: 1, dismissed: current.record.id });
      return preparationStatus(profileId);
    });
    // The library switch (C083): one operator action over the proven migration pieces. The
    // profile's own runtime lease is taken for the duration; after a completed switch or
    // rollback the preparation is released so launches reopen (old handles stay frozen; the
    // window reloads).
    // Coordinator checkpoints go to stderr: a stalled switch is diagnosable from the process log.
    const trace = owner => (phase, detail) => console.error(`[${owner}] ${phase}${detail?.operationId ? ' ' + detail.operationId : ''}`);
    const migration = require('./migration-switch').createMigrationSwitch({ registry: profileRegistry, preparation, userData: app.getPath('userData'), checkpoint: trace('switch'),
      runtimePool: { acquire: (...args) => profilePool ? profilePool.acquire(...args) : Promise.reject(Object.assign(new Error('Enable the local Barkpark runtime for this profile first'), { code: 'switch_runtime' })) } });
    migrationSwitch = migration;
    handle('migration:status', () => migration.status(profileService.view().profileId));
    const migrationAction = (name, run, done) => async () => {
      const id = profileService.view().profileId;
      let result;
      try { result = await run(id); } catch (error) { console.error(`[switch] ${name} failed: ${error.code || ''} ${error.message}`); throw error; }
      if (result.selection.status === done) await preparation.abort(id);
      return migration.status(id);
    };
    handle('migration:switch', migrationAction('switch', id => migration.switchToPaper(id), 'selected'));
    handle('migration:rollback', migrationAction('rollback', id => migration.rollback(id), 'rolled-back'));
    handle('migration:changed', id => migration.changedPaper(profileService.view().profileId, id));
    handle('migration:reconcile', async ({ id, action }) => { const profileId = profileService.view().profileId; try { await migration.reconcilePaper(profileId, id, action); } catch (error) { console.error(`[switch] reconcile ${action} ${id} failed: ${error.code || ''} ${error.message}`); throw error; } return migration.status(profileId); });
    // Portable profile (C085): export this profile to a chosen folder, import an export as a new
    // profile. The version that must match is the commit of the checkout the runtime is built from.
    const upstreamOf = source => { const packaged = require('./local-barkpark-source').releaseOf(source); if (packaged) return packaged.upstream; try { return require('node:child_process').execFileSync('git', ['rev-parse', 'HEAD'], { cwd: source, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { try { return fs.readFileSync(path.join(__dirname, '..', 'BARKPARK_REF'), 'utf8').trim(); } catch { return null; } } };
    portable = require('./profile-portable').createProfilePortable({ registry: profileRegistry, preparation, log: line => console.error(line),
      runtimePool: { acquire: (...args) => profilePool.acquire(...args), restore: (...args) => profilePool.restore(...args), reclaim: (...args) => profilePool.reclaim(...args) },
      sourceFor: () => { const local = readSettings().barkpark.local; return local?.enabled && local.source ? local.source : null; }, upstreamRef: upstreamOf,
      // An earlier version is one the runtime's checkout descends from. Without that history nothing precedes.
      precedes: (source, earlier, later) => { if (!/^[0-9a-f]{40}$/.test(earlier) || !/^[0-9a-f]{40}$/.test(later)) return false; try { require('node:child_process').execFileSync('git', ['merge-base', '--is-ancestor', earlier, later], { cwd: source, stdio: 'ignore' }); return true; } catch { return false; } },
      chooseFolder: async options => { const result = await dialog.showOpenDialog(win, options); return result.canceled ? null : result.filePaths[0]; },
      trash: folder => shell.trashItem(folder),
      progress: event => { if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('portable:progress', event); } });
    // Only an empty runtime recovery journal can reopen automatically. Pending
    // writer effects stay closed even without an interrupted switch or export.
    // This host started the profile's runtime anew: writes an earlier host sent to the old one have ended.
    const settleDeparted = profileId => {
      if (!readSettings().barkpark.local?.enabled) return;
      const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
      const done = require('./writer-admission').controller(store.createStore(profileRegistry.storeFor(profileId).storeDir, { create: false })).settleDeparted({ alive });
      if (done.settled) console.error(`[recovery] ${done.settled} write${done.settled === 1 ? '' : 's'} of an earlier host settled: their runtime no longer runs`);
    };
    runtimeReadyHook = async (profileId, connection) => { try { settleDeparted(profileId); } catch (error) { console.error(`[recovery] departed writes kept: ${error.message}`); } return reopenLeft(profileId, connection); };
    const reopenLeft = (profileId, connection) => require('./upstream-admission').reopenUnowned(require('./upstream-admission').createUpstreamAdmission(),
      { profileId, server: connection.server, token: connection.token, dataset: connection.dataset || 'production' },
      { inFlight: async () => { const selection = (await migration.status(profileId))?.selection?.status; if (['intent', 'replacing', 'rolling-back', 'blocked'].includes(selection)) return 'the interrupted library switch'; return portable.outcome(profileId)?.status === 'interrupted' ? 'the interrupted export' : null; } });
    handle('portable:chooseExport', () => portable.chooseExport(profileService.view().profileId));
    handle('portable:export', () => portable.exportChosen(profileService.view().profileId));
    handle('portable:import', () => portable.importChosen(profileService.view().profileId));
    // The control surface's `profile export` and `profile import` (C095): a folder given instead of the picker.
    handle('portable:exportTo', parent => portable.exportTo(profileService.view().profileId, String(parent || '')));
    handle('portable:importFrom', folder => portable.importFrom(profileService.view().profileId, String(folder || '')));
    handle('portable:discardExport', async () => { const id = profileService.view().profileId; try { await portable.discardExport(id); } catch (error) { console.error(`[export] discard failed: ${error.code || ''} ${error.message}`); throw error; } return preparationStatus(id); });
    handle('portable:discardImport', profileId => portable.discardImport(profileId));
    handle('portable:importAgain', profileId => portable.importAgain(profileService.view().profileId, profileId));
  } else { handle('preparation:status', () => ({ record: null, readOnly: false })); handle('preparation:dismiss', () => ({ record: null, readOnly: false })); handle('migration:status', () => null); for (const channel of ['portable:chooseExport', 'portable:export', 'portable:import', 'portable:exportTo', 'portable:importFrom', 'portable:discardExport', 'portable:discardImport', 'portable:importAgain']) handle(channel, () => { throw new Error('Export and import need an owned profile.'); }); handle('migration:changed', () => null); handle('migration:reconcile', () => null); }
  const originalHistory = () => {
    if (!profileService) throw new Error('Original history requires an owned profile.');
    const profileId = profileService.view().profileId;
    return require('./original-history').createOriginalHistory({ store: store.createStore(profileRegistry.storeFor(profileId).storeDir, { create: false }), profileId });
  };
  handle('originalHistory:list', () => originalHistory().list());
  handle('originalHistory:read', input => originalHistory().read(input));
  handle('originalHistory:choose', async () => {
    const history = originalHistory(); // Capture ownership before the native picker awaits.
    const result = await dialog.showOpenDialog(win, { title: 'Open an original migration backup', properties: ['openDirectory'] });
    return result.canceled ? null : history.add(result.filePaths[0]);
  });
  handle('app:openExternal', url => { if (/^https?:/.test(url)) shell.openExternal(url); return true; });
  handle('app:openPath', p => shell.openPath(p));
  // A fresh host after an aborted preparation (profile-launch-admission.js): the owned shutdown path runs first.
  handle('app:relaunch', () => { relaunchRequested = true; app.quit(); return true; }, true);
  handle('updates:status', () => updates.status());
  handle('updates:check', () => updates.check());
  handle('updates:download', () => updates.download());
  handle('updates:install', () => updates.status().auto && updateReady ? updateRestart.restart() : updates.install());
  // The browser (C089): site permissions, the import of places from a Chromium browser, suggestions.
  handle('browser:permission-answer', ({ id, decision }) => { permissionPrompts.get(id)?.(decision === 'allow' ? 'allow' : 'deny'); return true; }, true);
  handle('browser:permissions', () => browserSession().list());
  handle('browser:forgetPermission', origin => browserSession().forget(String(origin)));
  handle('browser:sources', () => require('./chrome-import').listSources({ home: process.env.BARKDOWN_CHROME_HOME || undefined }));
  handle('browser:import', source => {
    const result = require('./chrome-import').importPlaces(source, { home: process.env.BARKDOWN_CHROME_HOME || undefined });
    store.writeJson(require('./chrome-import').PLACES_FILE, { version: 1, importedAt: result.importedAt, source: result.source, counts: result.counts, places: result.places });
    placesCache = null;
    return { importedAt: result.importedAt, source: result.source, counts: result.counts, bar: result.bar };
  });
  handle('browser:places', () => { const value = places(); return value ? { importedAt: value.importedAt, source: value.source, counts: value.counts } : null; });
  handle('browser:suggest', query => require('./chrome-import').suggest(places()?.places || [], query));
  // The window keeps the agents' view of the tabs current and answers their requests to open one.
  handle('browser:tabs', ({ chatId, tabs }) => { browserTools().setTabs(chatId, tabs); return true; });
  handle('browser:agent-opened', detail => { browserTools().opened(detail); return true; });
  handle('browser:pause-answer', ({ id, decision }) => { pausePrompts.get(id)?.(decision === 'allow' ? 'allow' : 'deny'); return true; }, true);
  handle('browser:blocking', () => ({ ...blockerState }));
  handle('browser:blocked-count', id => blockedCounts.get(Number(id)) || 0);
  const pageCapture = require('./page-capture').createPageCapture({ webContentsFromId: id => require('electron').webContents.fromId(id), host: () => win?.webContents });
  handle('browser:capture', input => pageCapture(input));
  handle('browser:download-open', id => { const d = downloadsSeen.get(id); if (d?.state === 'completed') shell.openPath(d.path); return Boolean(d); });
  handle('browser:download-show', id => { const d = downloadsSeen.get(id); if (d) shell.showItemInFolder(d.path); return Boolean(d); });
  handle('browser:bridge', chatId => browserSpecFor(chatId));
  // The window answers a control command after it has been admitted in main.
  handle('control:result', ({ id, ...answer }) => { controlWaiting.get(id)?.(answer); return true; }, true);
  handle('app:settled', ({ id, result }) => { return quitSettlement.reply(id, result); }, true);
  handle('app:info', () => ({ version: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node, platform: process.platform, arch: process.arch, userData: store.dir() }));

  handle('state:load', () => {
    if (profileService) return profileService.load(profileService.view());
    const ws = store.readJson('workspace.json', null);
    if (!ws) return ws;
    // Messages saved before every message had an id get one now, once, and it is saved (shared/message-id.js).
    if (require('../shared/message-id').assignMessageIds(ws.chats)) store.writeJson('workspace.json', ws);
    const selection = require('./migration-selection').selectionStatus(store);
    return { ...ws, authority: selection.authority, selection: selection.status };
  });
  handle('state:save', state => { if (profileService) return profileService.save(profileService.view(), state); store.writeJson('workspace.json', state); return true; });
  // Quick open's search inside chats (chat-search.js): the request's profile only, read only.
  const chatSearch = require('./chat-search').createChatSearch();
  handle('chats:search', query => chatSearch.search(profileService ? store.createStore(profileRegistry.storeFor(profileService.view().profileId).storeDir, { create: false }) : store, String(query || '').slice(0, 200)));
  // Chat menu › Export as Markdown: the save dialog picks the file; only that file is written (chat-export.js).
  handle('chats:exportMarkdown', ({ title, markdown } = {}) => require('./chat-export').exportChatMarkdown({ title: String(title || ''), markdown,
    chooseFile: async ({ defaultName, filters }) => { const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), defaultName), filters }); return r.canceled || !r.filePath ? null : r.filePath; } }));
  // Website tab › Save page as Markdown file…: the clip (shared/clip.js clipMarkdown) goes to the one picked file.
  handle('browser:exportMarkdown', ({ title, markdown } = {}) => require('./chat-export').exportChatMarkdown({ title: String(title || 'Page'), markdown,
    chooseFile: async ({ defaultName, filters }) => { const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), defaultName), filters }); return r.canceled || !r.filePath ? null : r.filePath; } }));
  handle('state:command', command => { if (!profileService) throw new Error('Managed transcripts require profiles'); return profileService.workspaces.command(profileService.view().profileId, command); });

  handle('docs:agentEdit', async input => {
    const { id, binding } = typeof input === 'string' ? { id: input } : input;
    return id.startsWith('bp:') ? (await paperConnection.read(binding, c => require('./agent-edits').latest(id, c), true)).value : require('./agent-edits').latest(id);
  });
  // The note after an edit, as a read the next one can be made on. null when it holds anything but that edit.
  const readEdit = async (binding, documentId, done, rev) => {
    const id = documentId.slice(3);
    if (!done.afterBlocks) return null;
    try {
      const { value, binding: read } = await paperConnection.read(binding, c => id.startsWith('drafts.') && paperOrigin(c).kind === 'local' ? draftNotes(c).read(id) : c.viaCli ? barkpark.cliGetPaper(id, c.cliRouting) : barkpark.getPaper(c, id), false, { shown: true });
      return value.rev === rev && require('./paper-view').digest(value.blocks) === done.afterBlocks ? { rev, binding: read, title: value.title, blocks: value.blocks } : null;
    } catch { return null; }
  };
  handle('docs:undoAgentEdit', async ({ id, editId, binding }) => {
    if (!id.startsWith('bp:')) return require('./agent-edits').undo(id, editId, barkparkConfig());
    const done = await paperConnection.write(binding, c => require('./agent-edits').undo(id, editId, c));
    return { ...done, read: await readEdit(binding, id, done, done.rev) };
  });
  // The control surface's `note edit` (C095): the assistants' edit path, with its revision check and Undo receipt.
  handle('docs:applyEdit', async ({ id, mode, markdown, summary, baseRev, binding }) => {
    if (!String(id || '').startsWith('bp:') || !['append', 'replace'].includes(mode)) throw new Error('A Paper note and an edit mode (append or replace) are required.');
    const done = await paperConnection.write(binding, (c, view) => require('./agent-edits').apply({ id, mode, markdown: String(markdown || ''), summary: String(summary || 'Edited from the command line'), baseRev, view }, c));
    return { ...done, read: await readEdit(binding, id, done, done.afterRev) };
  });
  handle('docs:list', () => documents.list());
  handle('docs:get', id => documents.get(id));
  // Legacy retirement R4: the legacy store is never written by the app. Notes live on Paper; a
  // profile without a runtime enables one in Settings. Retained originals, rollback and adoption read the store.
  const legacyRefused = () => { throw Object.assign(new Error('Notes live on Paper now. Legacy notes are read-only; enable this profile’s local runtime in Settings to write a new note.'), { code: 'BARKDOWN_LEGACY_RETIRED' }); };
  for (const channel of ['docs:create', 'docs:save', 'docs:delete', 'docs:restore', 'docs:proposal']) handle(channel, legacyRefused);
  handle('docs:search', q => documents.search(q));
  handle('docs:related', id => documents.related(id));
  handle('docs:history', id => documents.history(id));
  handle('docs:paperProposals', async ({ slug, binding }) => (await paperConnection.read(binding, c => documents.paperProposals(slug, c), true)).value);
  handle('docs:resolvePaperProposal', async ({ slug, proposalId, accept, rev, binding }) => {
    if (!accept) {
      // Discard changes only this profile's proposal file. Refused before that write, it leaves nothing uncertain.
      let taking = false;
      return (await paperConnection.read(binding, c => {
        taking = true;
        documents.takePaperProposal(slug, proposalId, c);
        taking = false;
        return { ok: true };
      }, true).catch(error => { if (!taking) error.status ??= 409; throw error; })).value;
    }
    // Until the ops go out, no failure can have changed the Paper. The 409 says so to the writer fence, which
    // keeps an error without a status as a write that may have landed and then holds back export and the Paper switch.
    let sent = false;
    return paperConnection.write(binding, (c, view) => documents.keepPaperProposal(slug, proposalId, c, async proposal => {
      const current = c.viaCli ? await barkpark.cliGetPaper(slug, c.cliRouting) : await barkpark.getPaper(c, slug);
      if (!Number.isSafeInteger(rev) || !Number.isSafeInteger(current.rev)) {
        throw Object.assign(new Error('The revision of this Paper is unknown, so Keep could replace newer text. Nothing was changed. Reload the Paper before retrying.'), { code: 'paper_rev_unknown', status: 409 });
      }
      if (current.rev !== rev) return { conflict: true, rev: current.rev };
      const { markdownToBlocks } = require('../shared/portabledoc');
      const { appendOps, replaceBlockOps, replaceAllOps, provenTarget } = require('./paper-block-ops');
      const blocks = current.blocks || [];
      // A lost reply can leave an already committed proposal pending. Retrying
      // must reuse the inserted IDs so Barkpark rejects a second copy.
      const added = markdownToBlocks(proposal.markdown).map((block, index) => ({
        ...block, id: 'proposal-' + proposal.id + '-' + index,
      }));
      const expected = added.length;
      let ops;
      if (proposal.mode === 'append') ops = appendOps(added);
      else {
        const target = provenTarget(proposal, blocks);
        ops = proposal.mode === 'replace' ? replaceAllOps(target, added) : replaceBlockOps(target[0].id, added);
      }
      // Removals in a full replacement must not mask a missing paragraph.
      if (ops.filter(op => op.block).length !== expected) {
        throw Object.assign(new Error('Could not prepare every proposed block. Nothing was sent. The proposal is still pending.'), { status: 409 });
      }
      let result;
      sent = true;
      try {
        result = c.viaCli ? await barkpark.cliApplyOps(slug, ops, current.rev, c.cliRouting, view) : await barkpark.applyOps(c, slug, ops, current.rev, view);
      } catch (error) {
        if (error.code === 'duplicate_id') {
          error.message = 'The Paper already contains a block from this proposal. A previous save may have succeeded. Check the Paper before discarding the pending proposal.';
          error.status ??= 409;
        }
        throw error;
      }
      if (!require('./paper-view').confirmed(result, ops)) throw new Error('Barkpark did not confirm the complete change. The proposal is still pending. Check the Paper before retrying.');
      return { ok: true, rev: result.rev };
    })).catch(error => { if (!sent) error.status ??= 409; throw error; });
  });
  handle('docs:exportMarkdown', async id => { const doc = documents.get(id); const r = await dialog.showSaveDialog(win, { defaultPath: doc.id + '.md', filters: [{ name: 'Markdown', extensions: ['md'] }] }); if (r.canceled) return null; fs.writeFileSync(r.filePath, `# ${doc.title}\n\n${doc.markdown}`); return r.filePath; });

  handle('files:tree', root => files.tree(root));
  handle('files:read', ({ root, path: rel }) => files.read(root, rel));
  handle('files:write', ({ root, path: rel, text, mtime }) => files.write(root, rel, text, mtime));
  handle('files:search', ({ root, query }) => files.search(root, query));
  handle('files:exists', ({ root, path: rel }) => files.exists(root, rel));

  handle('git:status', root => git.status(root));
  handle('git:diff', ({ root, base, staged, path: rel }) => git.diff(root, { base, staged, path: rel }));
  handle('git:log', root => git.log(root));
  handle('git:revertFile', ({ root, path: rel }) => git.revertFile(root, rel));

  // Terminal work tabs: one shell per tab, output streamed back as term:data events.
  let legacyTerminalStore = null;
  function terminalContext() {
    if (profileService) return { profileId: profileService.view().profileId, storeDir: store.dir() };
    // Process control receipts are not legacy library content. Keeping them
    // outside barkdown preserves the strict shell-adoption inventory contract.
    if (!legacyTerminalStore) {
      const root = store.createStore(app.getPath('userData'), { create: false }).filePath('terminal-runtime/legacy');
      fs.mkdirSync(root, { recursive: true });
      legacyTerminalStore = store.createStore(root, { create: false });
    }
    const file = legacyTerminalStore.filePath('terminal-owner.json');
    let owner;
    if (fs.existsSync(file)) owner = JSON.parse(fs.readFileSync(file, 'utf8'));
    else { owner = { profileId: crypto.randomUUID() }; legacyTerminalStore.writeJson('terminal-owner.json', owner); }
    require('./profile-registry').validateProfileId(owner?.profileId);
    return { profileId: owner.profileId, storeDir: legacyTerminalStore.dir() };
  }
  handle('term:start', ({ id, chatId, root, cols, rows }) => terminal.start({ id, chatId, root, cols, rows, ...terminalContext(), send: event => win?.webContents.send('term:data', event) }));
  handle('term:status', ({ id, chatId }) => terminal.status({ id, chatId, ...terminalContext() }));
  handle('term:input', ({ id, chatId, sessionId, line }) => terminal.input({ id, chatId, sessionId, ...terminalContext() }, line));
  handle('term:write', ({ id, chatId, sessionId, data }) => terminal.write({ id, chatId, sessionId, ...terminalContext() }, data));
  handle('term:resize', ({ id, chatId, sessionId, cols, rows }) => terminal.resize({ id, chatId, sessionId, ...terminalContext() }, cols, rows));
  handle('term:stop', ({ id, chatId, sessionId }) => terminal.stop({ id, chatId, sessionId, ...terminalContext() }));

  handle('providers:status', () => providerStatus());
  handle('providers:shellEnvironment', () => shellEnvironment.status());
  handle('providers:tools', fresh => providerTools.all({ fresh: Boolean(fresh) }));
  handle('providers:login', provider => loginService().start(provider));
  handle('providers:loginStatus', provider => loginService().status(provider));
  handle('providers:loginCheck', provider => loginService().start(provider, 'status'));
  handle('providers:loginCancel', ({ provider, id }) => loginService().cancel(provider, id));
  // Pasted or dropped images land as files under userData/attachments; messages keep the path, and the
  // providers read the bytes when the prompt is sent (base64 blocks for Claude, local_image for Codex).
  const saveAttachment = (name, type, bytes) => {
    if (!/^image\/(png|jpeg|gif|webp)$/.test(type)) throw Object.assign(new Error('Only PNG, JPEG, GIF and WebP images can be attached'), { code: 'bad_attachment' });
    if (bytes.length > 20 * 1024 * 1024) throw Object.assign(new Error('Images are limited to 20 MB'), { code: 'bad_attachment' });
    const dir = path.join(store.dir(), 'attachments');
    fs.mkdirSync(dir, { recursive: true });
    const id = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }[type];
    const file = path.join(dir, id + '.' + ext);
    fs.writeFileSync(file, bytes);
    return { id, path: file, url: 'file:///' + file.replace(/\\/g, '/').replace(/^\//, ''), name: name || id + '.' + ext, mime: type, size: bytes.length };
  };
  handle('attachments:save', ({ name, mime, dataUrl }) => {
    const m = /^data:([\w.+-]+\/[\w.+-]+);base64,(.+)$/s.exec(dataUrl || '');
    if (!m) throw Object.assign(new Error('Unsupported attachment payload'), { code: 'bad_attachment' });
    return saveAttachment(name, mime || m[1], Buffer.from(m[2], 'base64'));
  });
  // An image named by path (the control surface's --image, C095). The bytes decide the type, so a path can
  // bring in an image and nothing else.
  handle('attachments:fromFile', file => {
    const target = String(file || '');
    if (!path.isAbsolute(target)) throw Object.assign(new Error('Give the image as an absolute path'), { code: 'bad_attachment' });
    let stat; try { stat = fs.statSync(target); } catch { throw Object.assign(new Error(`There is no file at ${target}`), { code: 'bad_attachment' }); }
    if (!stat.isFile()) throw Object.assign(new Error(`${target} is not a file`), { code: 'bad_attachment' });
    if (stat.size > 20 * 1024 * 1024) throw Object.assign(new Error('Images are limited to 20 MB'), { code: 'bad_attachment' });
    const bytes = fs.readFileSync(target), head = bytes.subarray(0, 12);
    const type = head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'image/png' : head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff ? 'image/jpeg'
      : /^GIF8[79]a/.test(head.toString('latin1', 0, 6)) ? 'image/gif' : head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp' : null;
    if (!type) throw Object.assign(new Error(`${path.basename(target)} is not a PNG, JPEG, GIF or WebP image`), { code: 'bad_attachment' });
    return saveAttachment(path.basename(target), type, bytes);
  });
  handle('agent:start', async ({ chatId, messages, context, provider, session, prompt, images, options }) => {
    assertAgentLaunchOpen();
    if (profileService) return profileService.start(profileService.view(), { chatId, prompt, images, provider, attemptId: options?.attemptId, notes: options?.notes, mentions: options?.mentions });
    if (readSettings().barkpark.local?.enabled && localStatus().phase !== 'ready') throw Object.assign(new Error('Local Barkpark is not ready. Check Settings → Barkpark before starting a run.'), { code: 'BARKDOWN_SEND_NOT_STARTED' });
    const s = readSettings();
    const chosen = provider || s.provider || defaultProvider();
    assertProviderFolder(chosen, context?.folder);
    const o = options || {};
    // A chat's own model and effort win over the settings defaults.
    const settings = { providerBinary: s.providerBinary || {}, apiKey: decrypt(s.apiKeyEncrypted), model: chosen === 'api' ? (o.model || s.model) : s.model, claudeModel: chosen === 'claude' ? (o.model || s.claudeModel) : s.claudeModel, codexModel: chosen === 'codex' ? (o.model || s.codexModel) : s.codexModel, effort: o.effort || undefined };
    const runStoreDir = store.dir();
    // Only a run on the user's own tool needs the login-shell PATH; the API provider starts at once.
    if (chosen !== 'api') await providerEnvReady();
    const scope = captureScope({ storeDir: runStoreDir, context, connection: barkparkConfig() });
    await assertProviderAuthentication(chosen, settings, scope);
    assertProviderFolder(chosen, scope.context.folder);
    assertAgentLaunchOpen();
    return agent.start({ chatId, messages, prompt, images, notes: o.notes, context: scope.context, scope, provider: chosen, session, storeDir: runStoreDir, connection: scope.connection, settings, send: event => { if ((event.type === 'library_changed' || event.libraryChanged) && store.dir() === runStoreDir) documents.loadAll(); win?.webContents.send('agent:event', event); } });
  });
  handle('agent:cancel', runId => profileService ? profileService.cancel(profileService.view(), runId) : agent.cancel(runId));
  handle('agent:recover', input => { if (!profileService) throw new Error('Recovery requires a managed profile'); return profileService.recover(profileService.view(), input); });
  handle('agent:approve', ({ runId, approvalId, approved }) => profileService ? profileService.approve(profileService.view(), runId, approvalId, approved) : agent.respondApproval(runId, approvalId, approved));

  handle('web:fetchTitle', async url => { try { const r = await fetch(url, { signal: AbortSignal.timeout(8000) }); const html = await r.text(); return /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1]?.trim() || null; } catch { return null; } });

  handle('barkpark:test', config => barkpark.test({ ...barkparkConfig(), ...config, token: config?.token || barkparkConfig().token }));
  handle('barkpark:localStatus', () => localStatus());
  handle('barkpark:localRetry', async () => {
    if (profileService) { await reconcileLocal(); return localStatus(); }
    await localTransition.catch(() => {});
    if (!localRuntime) return reconcileLocal().then(localStatus);
    localTransition = (async () => { await localRuntime.stop(); await localRuntime.start(); })();
    await localTransition; return localStatus();
  });
  handle('barkpark:importCli', () => barkpark.importFromCli());
  // The canvas bundle comes from the connected Barkpark (cached under userData); vendored is the fallback.
  handle('barkpark:bundle', () => canvasBundle.resolve({ config: barkparkConfig(), cacheDir: path.join(profileService ? store.dir() : app.getPath('userData'), 'canvas-bundle'), vendorDir: path.join(__dirname, '..', 'renderer', 'vendor') }));
  // Markdown files and folders become notes, one request per note (markdown-import-ipc.js).
  markdownImportIpc = require('./markdown-import-ipc').registerMarkdownImportIpc({ handle, dialog, window: () => win, paperConnection, draftNotes, uploadMedia: barkpark.uploadMedia, closing: () => localQuitting,
    profileStore: () => { if (!profileService) throw new Error('Importing Markdown needs a profile’s local library.'); const profileId = profileService.view().profileId; return { profileId, store: store.createStore(profileRegistry.storeFor(profileId).storeDir, { create: false }) }; } });
  handle('barkpark:list', async () => {
    const generation = catalogGeneration;
    const { value } = await paperConnection.read(undefined, async c => {
      const paperOwner = paperNavigation.identify(c), origin = paperOrigin(c);
      const papers = await (c.viaCli ? barkpark.cliListAllPapers(c) : barkpark.listAllPapers(c));
      if (origin.kind === 'local') papers.push(...await draftNotes(c).list());
      return papers.map(paper => ({ ...paper, paperOwner, paperOrigin: origin }));
    });
    if (generation !== catalogGeneration) throw new Error('The library connection changed during refresh; refresh again.');
    return value;
  });
  const input = value => typeof value === 'string' ? { id: value } : value;
  handle('barkpark:createNote', async requestId => {
    const captured = await paperConnection.read(undefined, c => { draftNotes(c); });
    const paper = await paperConnection.write(captured.binding, c => draftNotes(c).create(requestId));
    return { ...paper, binding: captured.binding, connectionIdentity: captured.connectionIdentity };
  });
  // A note created with its text in one step (the control surface's `note new`): the same owned draft store.
  // `lenient` (a chat saved as a note): free Markdown converts block by block (main/chat-export.js) instead of being refused.
  handle('barkpark:createNoteWith', async ({ requestId, title, markdown, lenient }) => {
    if (!/^[a-f0-9-]{36}$/.test(String(requestId || ''))) throw new Error('A creation request id is required');
    const captured = await paperConnection.read(undefined, c => { draftNotes(c); });
    const native = lenient === true ? { blocks: require('./chat-export').chatNoteBlocks(String(title || ''), String(markdown || '')) } : null;
    const paper = await paperConnection.write(captured.binding, c => draftNotes(c).create(requestId, { title: String(title || ''), markdown: native ? '' : String(markdown || '') }, native));
    return { ...paper, binding: captured.binding, connectionIdentity: captured.connectionIdentity };
  });
  const deletions = c => require('./paper-deletions').createPaperDeletions(ordinaryNoteOptions(c));
  handle('barkpark:deletedNotes', async () => {
    const result = await paperConnection.read(undefined, c => deletions(c).list());
    return { records: result.value, binding: result.binding };
  });
  handle('barkpark:deleteNote', ({ id, revision, binding }) => paperConnection.write(binding, c => deletions(c).remove(id, revision)));
  handle('barkpark:checkDeletion', ({ key, binding }) => paperConnection.read(binding, c => deletions(c).reconcile(key)).then(r => r.value));
  handle('barkpark:recoverNote', async ({ key, binding }) => {
    const paper = await paperConnection.write(binding, c => deletions(c).recover(key));
    return { ...paper, binding };
  });
  handle('barkpark:get', async value => {
    const request = input(value), { id, binding, rebind } = request;
    const drafts = profileService ? paperDrafts() : null;
    const result = await paperConnection.read(binding, async (c, needsBlocks) => {
      if (rebind !== true && Object.hasOwn(request, 'paperOwner')) paperNavigation.assert(request.paperOwner, c);
      const paperOwner = paperNavigation.identify(c);
      const light = { light: request.light === true && !needsBlocks };
      const paper = await (id.startsWith('drafts.') && paperOrigin(c).kind === 'local' ? draftNotes(c).read(id, light) : c.viaCli ? barkpark.cliGetPaper(id, c.cliRouting, light) : barkpark.getPaper(c, id, light));
      return { ...paper, paperOwner };
    }, false, { rebind: rebind === true, shown: request.shown === true });
    return { ...result.value, binding: result.binding, connectionIdentity: result.connectionIdentity,
      recoveryToken: drafts?.open({ id, paperOwner: result.value.paperOwner }) };
  });
  handle('barkpark:search', async value => {
    const { id: query, binding } = input(value);
    return (await paperConnection.read(binding, async c => {
      const rows = await (c.viaCli ? barkpark.cliSearch(query, 20, c.cliRouting) : barkpark.search(c, query));
      if (paperOrigin(c).kind === 'local') rows.push(...await draftNotes(c).search(query));
      const paperOwner = paperNavigation.identify(c);
      return rows.map(row => ({ ...row, paperOwner }));
    })).value;
  });
  handle('barkpark:backlinks', async value => { const { id, binding } = input(value); return (await paperConnection.read(binding, c => c.viaCli ? barkpark.cliBacklinks(id, c.cliRouting) : barkpark.backlinks(c, id))).value; });
  handle('barkpark:related', async value => { const { id, binding } = input(value); return (await paperConnection.read(binding, c => c.viaCli ? [] : barkpark.related(c, id))).value; });
  handle('barkpark:history', async value => { const { id, binding } = input(value); return (await paperConnection.read(binding, c => c.viaCli ? barkpark.cliHistory(id, c.cliRouting) : barkpark.history(c, id))).value; });
  handle('barkpark:applyOps', input => paperConnection.save(input, (c, view) => {
    const { slug, ops, ifRev } = input;
    if (slug.startsWith('drafts.') && paperOrigin(c).kind === 'local') return draftNotes(c).apply(slug, ops, ifRev, view);
    return c.viaCli ? barkpark.cliApplyOps(slug, ops, ifRev, c.cliRouting, view) : barkpark.applyOps(c, slug, ops, ifRev, view);
  }));
  handle('barkpark:uploadMedia', ({ binding, ...payload }) => paperConnection.write(binding, c => barkpark.uploadMedia(c, payload)));
  handle('barkpark:publish', input => paperConnection.convertHtml(input, async (c, ops, view) => {
    const { id, rev } = view;
    try {
      return c.viaCli ? await barkpark.cliApplyOps(id, ops, rev, c.cliRouting, view) : await barkpark.applyOps(c, id, ops, rev, view);
    } catch (error) {
      if (error.code === 'precondition_failed') {
        // Refresh without replacing the draft's binding or retrying its edit.
        const read = c.viaCli ? barkpark.cliGetPaper(id, c.cliRouting) : barkpark.getPaper(c, id);
        await read.catch(() => {});
      }
      throw error;
    }
  }));
  handle('barkpark:patchTitle', ({ slug, title, binding }) => paperConnection.write(binding, c => barkpark.cliPatchTitle(slug, title, c.cliRouting)));
  handle('barkpark:import', async value => {
    const { id, binding } = input(value);
    const { value: paper } = await paperConnection.read(binding, c => c.viaCli ? barkpark.cliGetPaper(id, c.cliRouting) : barkpark.getPaper(c, id));
    if (paper.markdownError) throw new Error('Import would lose content: ' + paper.markdownError + ' Open the original Paper instead.');
    const markdown = paper.markdown || (paper.html ? barkpark.htmlToText(paper.html) : paper.excerpt);
    const doc = documents.create({ title: paper.title, markdown, actor: 'barkpark-import', tags: [...(paper.tags || []), 'barkpark'] });
    return doc;
  });
  // Export one note (main/note-export.js): read it as barkpark:get does, then write only the file the person
  // picks in the save dialog (Markdown also a new pictures folder beside it), or copy it as Markdown.
  handle('barkpark:exportNote', async value => {
    const request = input(value), { id, binding, format } = request;
    const { value: { paper, server, token } } = await paperConnection.read(binding, async c => {
      if (Object.hasOwn(request, 'paperOwner')) paperNavigation.assert(request.paperOwner, c);
      const paper = await (id.startsWith('drafts.') && paperOrigin(c).kind === 'local' ? draftNotes(c).read(id) : c.viaCli ? barkpark.cliGetPaper(id, c.cliRouting) : barkpark.getPaper(c, id));
      return { paper, server: c.server || '', token: c.token || '' };
    });
    return require('./note-export').exportNote({ paper, format, server, token,
      chooseFile: async ({ defaultName, filters }) => { const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), defaultName), filters }); return r.canceled || !r.filePath ? null : r.filePath; },
      printPdf: (html, title) => require('./note-pdf').printHtmlToPdf(html, title),
      writeClipboard: text => clipboard.writeText(text) });
  });
  // Export a page with its sub-pages (main/note-export.js exportTree): each node in the Pages tree is read as
  // barkpark:get does, and only new files and folders inside the folder the person picks are written.
  handle('barkpark:exportTree', async value => {
    const { tree, binding } = value || {};
    if (!tree || typeof tree.id !== 'string') throw new Error('Choose a page to export.');
    const { value: { server, token } } = await paperConnection.read(binding, async c => ({ server: c.server || '', token: c.token || '' }));
    const readNote = async node => {
      if (typeof node?.id !== 'string' || node.local) throw new Error('Only Paper notes export with their sub-pages.');
      return (await paperConnection.read(binding, async c => {
        if (node.paperOwner) paperNavigation.assert(node.paperOwner, c);
        return node.id.startsWith('drafts.') && paperOrigin(c).kind === 'local' ? draftNotes(c).read(node.id) : c.viaCli ? barkpark.cliGetPaper(node.id, c.cliRouting) : barkpark.getPaper(c, node.id);
      })).value;
    };
    return require('./note-export').exportTree({ tree, readNote, server, token,
      chooseFolder: async () => { const r = await dialog.showOpenDialog(win, { title: 'Export with sub-pages', buttonLabel: 'Export here', defaultPath: app.getPath('documents'), properties: ['openDirectory', 'createDirectory'] }); return r.canceled || !r.filePaths?.[0] ? null : r.filePaths[0]; } });
  });
}

// The keychain item that protects stored secrets is named after the application. A source run
// keeps the development name. The built application is "Barkdown", so it never asks for the
// development item. An isolated instance (its own user data folder) may carry its own name,
// so a rehearsal's keychain item is its own and can be removed with it.
const appNameArg = process.argv.find(a => a.startsWith('--app-name='));
if (appNameArg && process.argv.some(a => a.startsWith('--user-data=')) && /^[\w .-]{3,60}$/.test(appNameArg.slice('--app-name='.length))) app.setName(appNameArg.slice('--app-name='.length));
else if (app.isPackaged) app.setName('Barkdown');
const userDataArg = process.argv.find(a => a.startsWith('--user-data='));
if (userDataArg) app.setPath('userData', require('./control-client').resolveUserData(userDataArg.slice('--user-data='.length)));
const ownsInstance = app.requestSingleInstanceLock();
if (!ownsInstance) app.quit();
app.on('second-instance', () => { updateRestart.wake(); if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

// A process that dies says why in the log: a website tab's page, the GPU or the network service.
app.on('render-process-gone', (_e, contents, details) => console.error(`[process] ${contents.getType()} page gone: ${details.reason} (exit ${details.exitCode})`));
app.on('child-process-gone', (_e, details) => console.error(`[process] ${details.type}${details.name ? ' ' + details.name : ''} gone: ${details.reason} (exit ${details.exitCode})`));
app.whenReady().then(async () => {
  installUpdates();
  if (!ownsInstance) return;
  updateCopy.tidy().catch(error => console.error('[updates]', error.message)); // after the lock: another Barkdown may be copying
  // Waking from sleep: an offline sync runner tries at once (the window's `online` event does the same).
  powerMonitor.on('resume', syncOnline);
  // The Mac is shutting down or logging out: an update being installed is given up.
  powerMonitor.on('shutdown', () => updateRestart.powerOff());
  bootBusy = true;
  const { acquireAuthorityLease, createLegacyAdoption } = require('./legacy-authority-adoption');
  authorityOwnership = await acquireAuthorityLease(app.getPath('userData'));
  const adoption = createLegacyAdoption({ userData: app.getPath('userData'), ownership: authorityOwnership, readSecrets: adoptionSecrets });
  adoptionView = require('./adoption-window').createAdoptionWindow();
  // A legacy library beside no profile registry is offered for adoption at an ordinary launch.
  const legacyPresent = fs.existsSync(path.join(app.getPath('userData'), 'barkdown', 'workspace.json')) && !fs.existsSync(path.join(app.getPath('userData'), 'profile-data', 'registry.json'));
  const boot = await require('./adoption-boot').prepareAdoptionBoot({ adoption, requested: process.argv.includes('--adopt-legacy'), legacyPresent, rollback: process.argv.includes('--rollback-adoption'), profiles: PROFILE_MODE, choose: state => adoptionView.choose(state) });
  authorityOwnership.assertOwned();
  if (boot.mode === 'quit') { bootBusy = false; app.quit(); return; }
  if (boot.mode === 'profiles') {
    appSettingsStore = store.createStore(path.join(app.getPath('userData'), 'app-settings'));
    profileRegistry = require('./profile-registry').createProfileRegistry(boot.root || path.join(app.getPath('userData'), 'profile-data'));
    if (!profileRegistry.load()) {
      if (!boot.createEmpty) throw new Error('Verified adopted registry is missing; refusing to create an empty library');
      profileRegistry.createProfile({ name: 'Personal' });
    }
    if (process.platform === 'darwin') {
      const repair = prepareProfileWriter(profileRegistry.load().selectedProfileId);
      if (repair) {
        const choice = await adoptionView.choose({ status: 'repairable', actions: ['repair-writer', 'quit'] });
        if (choice !== 'repair-writer') { bootBusy = false; app.quit(); return; }
        repair();
      }
    }
    profilePool = require('./profile-runtime').createProfileRuntimePool({ registry: profileRegistry, readSecrets: preparedLocalSecrets,
      onStatus: profileId => { if (profileService?.view().profileId === profileId) emitLocalStatus(localStatus()); } });
    profileService = require('./profile-service').createProfileService({ browserFor: browserSpecFor, registry: profileRegistry, runtimePool: profilePool, assertAuthentication: assertProviderAuthentication,
      settingsFor: source => { const s = readSettings(source); return { ...s, provider: s.provider || defaultProvider(), apiKey: decrypt(s.apiKeyEncrypted) }; },
      connectionFor: s => ({ ...s.barkpark, token: decrypt(s.barkpark.tokenEncrypted), viaCli: false }), defaultProvider,
      sendEvent: event => { if (event.libraryChanged || event.type === 'library_changed') documents.loadAll({ seed: false }); win?.webContents.send('agent:event', event); } });
    profileGate = require('./profile-ipc').createProfileIpcGate(profileService);
    bindForegroundStore(profileRegistry.storeFor(profileService.view().profileId).storeDir);
    goalService = require('./goal-service').createGoalService({ registry: profileRegistry, profiles: profileService,
      sendEvent: event => win?.webContents.send('goals:changed', event),
      sendProviderEvent: event => { if (event.libraryChanged || event.type === 'library_changed') documents.loadAll({ seed: false }); win?.webContents.send('agent:event', event); } });
  } else bindForegroundStore(path.join(app.getPath('userData'), 'barkdown'));
  try {
    if (!profileService && readSettings().barkpark.local?.enabled) await preparedLocalSecrets(store.createStore(store.dir()));
    syncBarkparkEnv();
  } catch (error) { localStartupError = error.message; }
  if (profileService) await reconcileLocal().catch(error => console.warn('Profile Barkpark:', error.message));
  else reconcileLocal().catch(error => console.warn('Local Barkpark:', error.message));
  for (const word of ['Barkdown', 'Barkpark', 'PortableDoc', 'Codex']) session.defaultSession.addWordToSpellCheckerDictionary(word);
  documents.loadAll({ seed: !profileService });
  registerIpc();
  // Pictures of an imported profile are answered by its own runtime (media-origins.js).
  require('./media-origins').installMediaRedirect({ session: session.defaultSession, log: line => console.error(line), state: () => {
    if (!profileService || !profileConnection?.server || profileConnectionOwner !== profileService.view().profileId) return { current: null, former: [] };
    let former = []; try { former = store.createStore(profileRegistry.storeFor(profileConnectionOwner).storeDir, { create: false }).readJson('profile-import.json', null)?.mediaOrigins || []; } catch {}
    return { current: profileConnection.server, former };
  } });
  // The first runtime start ran before the handlers existed: check the launched profile's runtime now.
  if (runtimeReadyHook && profileService && profileConnection?.server) await runtimeReadyHook(profileService.view().profileId, profileConnection).catch(error => console.error(`[recovery] launch check failed: ${error.message}`));
  buildMenu();
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => callback(['clipboard-read', 'fullscreen'].includes(permission)));
  startControl();
  createWindow();
  bootBusy = false;
  adoptionView.close(); adoptionView = null;
  app.on('activate', () => { if (updateRestart.wake()) return; if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
}).catch(async error => {
  console.error('Library startup:', error.message);
  bootBusy = false;
  try {
    adoptionView ||= require('./adoption-window').createAdoptionWindow();
    await adoptionView.choose({ status: 'blocked', error: error.message, actions: ['quit'] });
  } finally { app.quit(); }
});

let localQuitDone = false, localQuitting = false, relaunchRequested = false, markdownImportIpc = null;
let agentLaunchClosed = false;
function assertAgentLaunchOpen() {
  if (agentLaunchClosed) throw Object.assign(new Error('Barkdown is shutting down; a new agent turn cannot start.'), { code: 'BARKDOWN_SEND_NOT_STARTED' });
}
const quitRuns = require('./quit-runs').createQuitRuns({ runs: require('./providers/runs').runs, agent });
const quitSettlement = require('./quit-settlement').createQuitSettlement({ getWindow: () => win });
const settleForQuit = require('./quit-settlement').createQuitQuestion({ settle: choice => quitSettlement.settle(choice), dialog, getWindow: () => win });
const windowLeave = require('./window-leave').createWindowLeave({ ask: settleForQuit, settlement: quitSettlement, dialog, getWindow: () => win, busy: () => localQuitting || updateRestart.busy() });
let cookiesFlushed = false;
// Sign-ins made in website tabs reach disk before the process ends: Chromium writes cookies lazily, and a
// quick quit lost a session once in the chain (C089). Two seconds at most, then the quit goes on.
function flushCookies() { return Promise.race([Promise.all([...browserSessions.keys()].map(p => session.fromPartition(p).cookies.flushStore().catch(() => {}))), new Promise(resolve => setTimeout(resolve, 2000))]); }
function openAgain() { app.relaunch({ args: relaunchArgs() }); }
app.on('before-quit', event => {
  if (bootBusy) { event.preventDefault(); return; }
  if (windowLeave.leaving()) { event.preventDefault(); cookiesFlushed = false; return; } // the window is asking already; the next quit starts afresh
  if (!cookiesFlushed) {
    event.preventDefault(); cookiesFlushed = true;
    flushCookies().then(() => app.quit());
    return;
  }
  // Restart now installs an update as the last step of its quit; any other quit passes straight through.
  if (updateRestart.beforeQuit(event, { drained: localQuitDone, draining: localQuitting })) return;
  if (!localQuitDone) {
    event.preventDefault();
    if (localQuitting) return;
    localQuitting = true;
    // These services close permanently. A refused renderer save must leave them
    // usable in the window that stays open; begin irreversible drain only after it accepts.
    settleForQuit('quit').then(async () => {
      agentLaunchClosed = true;
      await markdownImportIpc?.drain(); // the note being created finishes before its library stops
      const profiles = profileService?.close();
      const drivers = quitRuns.settle();
      await Promise.all([profiles, drivers, providerLogin?.shutdown(), terminal.shutdown(), goalService?.close()]);
    }).then(async () => { if (profilePool) await profilePool.shutdown(); else if (localRuntime) await localRuntime.stop(); }).then(() => {
      localQuitDone = true; if (updateRestart.drained()) return; if (relaunchRequested) openAgain(); app.quit();
    }).catch(error => {
      // First everything Restart now and the window held is let go; only then may a cancelled quit end here.
      localQuitting = false; relaunchRequested = false; cookiesFlushed = false; updateRestart.refused({ cancelled: error.code === 'QUIT_CANCELLED' }); quitSettlement.release();
      if (error.code === 'QUIT_CANCELLED') return;
      console.error('Owned profile shutdown:', error.message);
      const guidance = error.code === 'QUIT_RUN_UNCONFIRMED' ? 'Quit will remain blocked in this session. Your saved work is retained.' : 'Wait for shutdown, then try quitting again.';
      if (win && !win.isDestroyed()) dialog.showMessageBox(win, { type: 'error', title: 'Shutdown not verified', message: 'Barkdown is still open because owned work has not been verified stopped.', detail: `${error.message}\n${guidance}`, buttons: ['Keep open'] }).catch(() => {});
    });
    return;
  }
});
app.on('will-quit', () => { for (const service of syncServices.values()) service.stop(); adoptionView?.close(); authorityOwnership?.release(); browserBridgeInstance?.close(); require('./doc-channel').closeAll(); control?.close(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
