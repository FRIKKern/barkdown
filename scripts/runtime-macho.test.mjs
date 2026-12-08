// A library linked from outside the runtime is carried in beside what loads it and the link points at
// the copy; a link to a library that is not on the machine is refused. macOS only (Mach-O, clang).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { isMachO, foreignLinks, carryLibraries, loadCommands } from './runtime-macho.mjs';
if (process.platform !== 'darwin') { console.log('runtime-macho: macOS only, skipped'); process.exit(0); }
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'barkdown-macho-test-')));
try {
  const header = (name, bytes) => { const file = path.join(root, name); fs.writeFileSync(file, bytes); return isMachO(file); };
  const thin = Buffer.alloc(28);
  thin.writeUInt32LE(0xfeedface);
  assert.equal(header('thin32', thin), true);
  const fat = Buffer.alloc(40 + thin.length);
  fat.writeUInt32BE(0xcafebabf);
  fat.writeUInt32BE(1, 4);
  fat.writeBigUInt64BE(40n, 16);
  fat.writeBigUInt64BE(BigInt(thin.length), 24);
  thin.copy(fat, 40);
  assert.equal(header('fat64', fat), true);
  assert.equal(header('truncated-fat64', fat.subarray(0, -1)), false);
  assert.equal(header('java-class-header', Buffer.from('cafebabe00000041000e0a0002000307', 'hex')), false);
  const cc = (args, cwd) => execFileSync('/usr/bin/clang', args, { cwd, stdio: 'ignore' });
  const host = path.join(root, 'host'), runtime = path.join(root, 'runtime', 'lib'); fs.mkdirSync(host); fs.mkdirSync(runtime, { recursive: true });
  fs.writeFileSync(path.join(host, 'dep.c'), 'int dep(void) { return 7; }\n');
  cc(['-dynamiclib', 'dep.c', '-o', 'libdep.dylib', '-install_name', path.join(host, 'libdep.dylib')], host);
  fs.writeFileSync(path.join(runtime, 'nif.c'), 'int dep(void); int nif(void) { return dep(); }\n');
  cc(['-bundle', 'nif.c', '-o', 'nif.so', '-L' + host, '-ldep'], runtime); fs.rmSync(path.join(runtime, 'nif.c'));
  const top = path.join(root, 'runtime');
  assert.deepEqual(foreignLinks(top), [{ file: 'lib/nif.so', library: path.join(host, 'libdep.dylib') }]);
  const collision = path.join(runtime, 'libdep.dylib');
  fs.writeFileSync(collision, 'existing unrelated file');
  assert.throws(() => carryLibraries(top), /already holds another file/);
  assert.equal(fs.readFileSync(collision, 'utf8'), 'existing unrelated file');
  assert.ok(loadCommands(path.join(runtime, 'nif.so')).libraries.includes(path.join(host, 'libdep.dylib')));
  fs.unlinkSync(collision);
  assert.deepEqual(carryLibraries(top), [{ library: path.join(host, 'libdep.dylib'), to: 'lib/libdep.dylib' }]);
  assert.deepEqual(foreignLinks(top), []);
  assert.ok(loadCommands(path.join(runtime, 'nif.so')).libraries.includes('@loader_path/libdep.dylib'));
  for (const file of ['nif.so', 'libdep.dylib']) execFileSync('codesign', ['--verify', path.join(runtime, file)]);
  // The library the build host had is gone: nothing to carry, and the runtime is refused.
  fs.rmSync(path.join(runtime, 'libdep.dylib')); execFileSync('install_name_tool', ['-change', '@loader_path/libdep.dylib', path.join(host, 'gone.dylib'), path.join(runtime, 'nif.so')], { stdio: 'ignore' });
  assert.throws(() => carryLibraries(top), /gone\.dylib, which is not on this machine to carry/);
  console.log('runtime-macho: carried and refused as expected');
} finally { fs.rmSync(root, { recursive: true, force: true }); }
