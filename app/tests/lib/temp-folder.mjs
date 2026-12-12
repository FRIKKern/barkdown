// Temp folders for tests, made under the real path of the system temp folder.
// On macOS os.tmpdir() is under /var/folders, and /var is a link to /private/var (as /tmp is to /private/tmp).
// The app refuses, on purpose, a store or profile root that goes through a symbolic link, so a test that hands
// it a folder under the plain temp path fails on a stock Mac and passes only with a TMPDIR that is not a link.
// These helpers resolve the link first; the app's check stays as it is. On Windows `.native` also expands
// short 8.3 names (RUNNER~1) to the long path.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The system temp folder, with every link in its path resolved.
export const tempRoot = () => fs.realpathSync.native(os.tmpdir());

// A new folder named <prefix><random> under tempRoot(), as fs.mkdtempSync(path.join(os.tmpdir(), prefix)) would make it.
export const tempFolder = prefix => fs.mkdtempSync(path.join(tempRoot(), prefix));
