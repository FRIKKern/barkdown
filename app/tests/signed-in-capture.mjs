// The status pictures show the app as someone who has set it up sees it, on a machine where nobody is signed in and
// no provider is asked (tests/status-shots.mjs with BARKDOWN_SHOTS_SAMPLE_REASON set).
// - signedInBoot() writes a start file into the run's own profile folder. It starts the real app, with one thing
//   replaced: the process the app would ask "is this provider signed in?" answers Claude Code yes, Codex no, and
//   refuses everything else. No provider tool starts and no credential is read. The app's own files are unchanged.
// - refuseSetupPrompts() refuses a picture that shows the app is not set up, whichever way it was started.
import fs from 'node:fs';
import path from 'node:path';
import { drawnText } from './visual-machine-text.mjs';

// No credential of the machine reaches the app in such a run, so nothing but the stand-in can say "signed in".
export const NO_CREDENTIALS = Object.freeze({ BARKDOWN_PROVIDER: '', ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', CLAUDE_CODE_OAUTH_TOKEN: '', CODEX_API_KEY: '' });

// Runs in the Electron main process before main.js. provider-login keeps its own state machine; only the process
// it would start is replaced, as in tests/provider-discovery.live.mjs.
function answerSignIn(login) {
  const original = login.createProviderLogin;
  login.createProviderLogin = options => original({ ...options, launch: async ({ onMessage }) => {
    let finish;
    const finished = new Promise(resolve => { finish = resolve; });
    return { ready: Promise.resolve(), finished, stop() { finish({}); }, send(message) {
      if (message.operation !== 'status') throw new Error('The status pictures sign in to nothing.');
      onMessage({ type: 'result', state: message.provider === 'claude' ? 'signed-in' : 'signed-out' });
    } };
  } });
}

export function signedInBoot(folder, appDir) {
  const file = path.join(folder, 'signed-in-boot.cjs'), at = name => JSON.stringify(path.join(appDir, name));
  // Electron reads the name and version from package.json only when it is given the app's folder.
  fs.writeFileSync(file, `const { app } = require('electron'), manifest = require(${at('package.json')});
app.setAppPath(${JSON.stringify(appDir)});
app.setName(manifest.productName || manifest.name);
app.setVersion(manifest.version);
(${answerSignIn.toString()})(require(${at('main/provider-login.js')}));
require(${at('main/main.js')});
`);
  return file;
}

const SETUP_PROMPT = /No assistant is set up yet|Set up an assistant|not signed in/i;
export async function refuseSetupPrompts(page) {
  const found = (await drawnText(page)).map(text => SETUP_PROMPT.exec(text)?.[0]).find(Boolean);
  if (found) throw new Error(`Refusing to capture: the page says "${found}", so the picture would show an app that is not set up. Set BARKDOWN_SHOTS_SAMPLE_REASON to picture the sample transcript without a login, or sign in to Claude Code first.`);
}
