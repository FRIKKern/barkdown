// A library takes 60 saves a minute from one key. Someone who writes without a stop can reach that alone: after 30 saves in
// a minute they come 1.2 seconds apart, with more words in each. `hurry`: a tab that closes, or an app that quits, does not wait.
const AT_ONCE = 30, GAP_MS = 1200;
export function createSavePace({ hurry = () => false, now = Date.now, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const saves = [];
  return async function pace() {
    while (saves[0] <= now() - 60_000) saves.shift();
    if (saves.length >= AT_ONCE) while (!hurry() && now() - saves.at(-1) < GAP_MS) await wait(50);
    saves.push(now());
  };
}
