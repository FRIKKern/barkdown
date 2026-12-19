import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { auditPostgresNotices, parseModuleDeclarations, parsePgxsPrograms } from './audit-postgres-notices.mjs';
import { readLibxsltIdentity, readIcuToolIdentity } from './pe-export-data.mjs';
import { libxsltImage, icuToolImage } from './pe-export-fixture.mjs';

const fixture=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'barkdown-pg-notices-Chø-'));
const runtime=path.join(fixture,'runtime'),provenance=path.join(fixture,'originals'),gnu=path.join(fixture,'gnu'),modules=path.join(fixture,'modules');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const write=(file,b)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,b);};
const json=(file,value)=>write(file,JSON.stringify(value,null,2)+'\n');
const image=Buffer.alloc(512);image.write('MZ');image.writeUInt32LE(64,0x3c);image.writeUInt32LE(0x4550,64);image.writeUInt16LE(0x8664,68);image.writeUInt16LE(1,70);image.writeUInt16LE(240,84);image.writeUInt16LE(0x20b,88);
const original=Buffer.from('Original copyright and license fixture\r\nUnchanged original bytes\r\n');
for(const name of ['bin/icuuc77.dll','bin/new.exe','lib/icuuc77.dll','lib/utf8_and_big5.dll','lib/plpython3.dll','lib/system_stats.dll','lib/pgxs/src/test/isolation/isolationtester.exe','lib/pgxs/src/test/isolation/pg_isolation_regress.exe','lib/pgxs/src/test/regress/pg_regress.exe'])write(path.join(runtime,name),image);
const libxslt=libxsltImage();write(path.join(runtime,'bin/libxslt.dll'),libxslt);
const icuTool=icuToolImage();write(path.join(runtime,'bin/icutu77.dll'),icuTool);
write(path.join(runtime,'vendor.txt'),original);
const files=fs.readdirSync(runtime,{recursive:true}).filter(f=>fs.lstatSync(path.join(runtime,f)).isFile()).map(file=>{const b=fs.readFileSync(path.join(runtime,file));return {path:file.split(path.sep).join('/'),bytes:b.length,sha256:sha(b)};});
const mark={version:1,platform:'win32',arch:'x64',postgres:'18.4',sourceSha256:'f'.repeat(64),sourceUrl:'https://example.invalid/owned-fixture.zip',licenses:['vendor.txt'],files};json(path.join(runtime,'barkdown-postgres.json'),mark);
const markBytes=fs.readFileSync(path.join(runtime,'barkdown-postgres.json'));
const versionBytes=Buffer.from(JSON.stringify([{file:'icuuc77.dll',fileVersion:'77, 1, 0, 0'},{file:'libxslt.dll',fileVersion:null},{file:'icutu77.dll',fileVersion:null}]));write(path.join(provenance,'versions.json'),versionBytes);
const pgCommit='a'.repeat(40),icuCommit='b'.repeat(40);
const source=(name,version,repo,tag,commit,sourcePath)=>{
  write(path.join(provenance,name,sourcePath),original);
  return {name,version,repo,tag,commit,tagChain:[{kind:'ref',body:{ref:'refs/tags/'+tag,object:{type:'commit',sha:commit}}}],files:[{path:name+'/'+sourcePath,sourcePath,url:'https://raw.githubusercontent.com/'+repo+'/'+commit+'/'+sourcePath,bytes:original.length,sha256:sha(original)}]};
};
const prepared={version:1,status:'incomplete-preparation',distributionReady:false,postgresMarker:{sha256:sha(markBytes),archiveSha256:mark.sourceSha256},versionEvidence:{path:'versions.json',bytes:versionBytes.length,sha256:sha(versionBytes)},nativeFiles:files.filter(f=>/^bin\/.*\.dll$/.test(f.path)),libxsltIdentity:{path:'bin/libxslt.dll',bytes:libxslt.length,sha256:sha(libxslt),identity:readLibxsltIdentity(libxslt)},sources:[source('icu','77.1','unicode-org/icu','release-77-1',icuCommit,'LICENSE'),source('postgresql','18.4','postgres/postgres','REL_18_4',pgCommit,'COPYRIGHT'),source('libxslt','1.1.45','GNOME/libxslt','v1.1.45','d'.repeat(40),'Copyright')]};
prepared.sources[2].identityFiles=[['libxslt/xslt.c','const char *xsltEngineVersion = LIBXSLT_VERSION_STRING LIBXSLT_VERSION_EXTRA;\nconst int xsltLibxsltVersion = LIBXSLT_VERSION;\n'],['libxslt/xsltconfig.h.in','#define LIBXSLT_VERSION_STRING "@LIBXSLT_VERSION_NUMBER@"\n#define LIBXSLT_VERSION @LIBXSLT_VERSION_NUMBER@\n']].map(([sourcePath,text])=>{const b=Buffer.from(text),file='libxslt/'+sourcePath;write(path.join(provenance,file),b);return {path:file,sourcePath,url:'https://raw.githubusercontent.com/GNOME/libxslt/'+prepared.sources[2].commit+'/'+sourcePath,bytes:b.length,sha256:sha(b)};});
const savePrepared=value=>json(path.join(provenance,'provenance.json'),value);savePrepared(prepared);json(path.join(gnu,'provenance.json'),{version:1,status:'incomplete-preparation',distributionReady:false,sources:[]});
const pgxsMake=(subdir,names)=>`subdir = ${subdir}\nall: ${names.map(n=>n+'$(X)').join(' ')}\n`+names.map(n=>`${n}$(X): ${n}.o\n\t$(CC) -o $@\n\t$(INSTALL_PROGRAM) ${n}$(X) '$(DESTDIR)$(pgxsdir)/$(subdir)/${n}$(X)'\n`).join('');
const makeInputs=[['GNUmakefile','# Root build declaration\n'],['src/backend/utils/mb/conversion_procs/utf8_and_big5/Makefile','NAME = utf8_and_big5\ninclude $(srcdir)/../proc.mk\n'],['src/backend/utils/mb/conversion_procs/proc.mk','include $(top_srcdir)/src/Makefile.shlib\n'],['src/pl/plpython/Makefile','NAME = plpython$(python_majorversion)\ninclude $(top_srcdir)/src/Makefile.shlib\n'],['src/test/isolation/Makefile',pgxsMake('src/test/isolation',['isolationtester','pg_isolation_regress'])],['src/test/regress/GNUmakefile',pgxsMake('src/test/regress',['pg_regress'])],['COPYRIGHT',original.toString()]];
const build={version:1,status:'incomplete-preparation',distributionReady:false,repo:'postgres/postgres',tag:'REL_18_4',commit:pgCommit,url:'https://codeload.github.com/postgres/postgres/tar.gz/'+pgCommit,archive:{sha256:'c'.repeat(64)},files:[],modules:[]};
for(const [file,text] of makeInputs){const b=Buffer.from(text);write(path.join(modules,file),b);build.files.push({path:file,archivePath:'postgres-'+pgCommit+'/'+file,bytes:b.length,sha256:sha(b)});if(/\/(?:GNUmakefile|Makefile)$/.test(file))build.modules.push(...parseModuleDeclarations(file,text));}
const saveBuild=value=>json(path.join(modules,'provenance.json'),value);saveBuild(build);
const options=name=>({runtime,provenance,gnu,modules,output:path.join(fixture,name)});

assert.deepEqual(parseModuleDeclarations('src/program/Makefile','NAME = not_a_module\n'),[]);
assert.deepEqual(parseModuleDeclarations('contrib/example/Makefile','MODULES = first \\\n second # comment\nMODULE_big = $(unknown)\n').map(r=>r.name),['first','second']);
assert.equal(parseModuleDeclarations('src/pl/Makefile','NAME = plpython$(python_majorversion)\ninclude Makefile.shlib\n')[0].variable,'python_majorversion');
const targetSource=pgxsMake('src/test/isolation',['isolationtester']);
assert.equal(parsePgxsPrograms('src/test/isolation/Makefile',targetSource)[0].payloadPath,'lib/pgxs/src/test/isolation/isolationtester.exe');
assert.deepEqual(parsePgxsPrograms('src/test/other/Makefile',targetSource),[]);
assert.deepEqual(parsePgxsPrograms('src/test/isolation/Makefile',targetSource.replace('all: isolationtester$(X)','all: $(unresolved)')),[]);
assert.deepEqual(parsePgxsPrograms('src/test/isolation/Makefile',targetSource.replace('isolationtester$(X): isolationtester.o','another$(X): isolationtester.o')),[]);
assert.deepEqual(parsePgxsPrograms('src/test/isolation/Makefile',targetSource.replace('$(pgxsdir)','$(bindir)')),[]);
const report=auditPostgresNotices(options('audit'));
assert.deepEqual(report.publisherArtifacts,[]);
savePrepared({...prepared,publisherArtifacts:null});assert.throws(()=>auditPostgresNotices(options('invalid-publisher')),/Unsupported\/changed winpthreads/);assert.equal(fs.existsSync(path.join(fixture,'invalid-publisher')),false);
const publisherPin=JSON.parse(fs.readFileSync(new URL('./windows-winpthreads-pin.json',import.meta.url)));
savePrepared({...prepared,publisherArtifacts:[publisherPin]});assert.throws(()=>auditPostgresNotices(options('foreign-publisher-native')),/native bytes differ/);assert.equal(fs.existsSync(path.join(fixture,'foreign-publisher-native')),false);savePrepared(prepared);
assert.equal(report.distributionReady,false);assert.equal(report.status,'incomplete-preparation');assert.equal(report.native.length,11);assert.equal(report.sources.length,3);
const find=p=>report.native.find(r=>r.path===p);
assert.equal(find('bin/icuuc77.dll').component,'icu');assert.equal(find('lib/utf8_and_big5.dll').component,'postgresql');assert.equal(find('lib/plpython3.dll').moduleDeclaration.variable,'python_majorversion');
assert.equal(find('lib/icuuc77.dll').resourceVersion, null);
assert.ok(report.gaps.some(g => g.path === 'lib/icuuc77.dll' && g.reason.includes('byte-bound native version')));
assert.equal(find('lib/system_stats.dll').component,null);assert.equal(find('bin/new.exe').component,null);
for(const file of ['lib/pgxs/src/test/isolation/isolationtester.exe','lib/pgxs/src/test/isolation/pg_isolation_regress.exe','lib/pgxs/src/test/regress/pg_regress.exe'])assert.equal(find(file).component,'postgresql');
assert.equal(find('lib/pgxs/src/test/regress/pg_regress.exe').programDeclaration.sourcePath,'src/test/regress/GNUmakefile');
assert.equal(find('bin/libxslt.dll').embeddedIdentity.version,'1.1.45');assert.equal(report.gaps.some(g=>g.path==='bin/libxslt.dll'),false);
assert.ok(report.gaps.some(g=>g.path==='bin/icutu77.dll'),'Old provenance must keep the unsupported tool attribution open');
const icuDeclarationTexts=[['icu4c/source/tools/toolutil/udbgutil.cpp','{ "version", paramStatic, U_ICU_VERSION,0 }\nreturn systemParams[i].paramName;\nreturn systemParams[i].paramFunction(&(systemParams[i]),buffer,bufferCapacity,status);\n'],['icu4c/source/common/unicode/uvernum.h','#define U_ICU_VERSION "77.1"\n'],['icu4c/source/tools/toolutil/toolutil.vcxproj','<ClCompile Include="udbgutil.cpp" />\n']];
const icuPrepared=structuredClone(prepared);icuPrepared.icuToolIdentity={path:'bin/icutu77.dll',bytes:icuTool.length,sha256:sha(icuTool),identity:readIcuToolIdentity(icuTool)};
icuPrepared.sources[0].identityFiles=icuDeclarationTexts.map(([sourcePath,text])=>{const b=Buffer.from(text),file='icu/'+sourcePath;write(path.join(provenance,file),b);return {path:file,sourcePath,url:'https://raw.githubusercontent.com/unicode-org/icu/'+icuCommit+'/'+sourcePath,bytes:b.length,sha256:sha(b)};});
savePrepared(icuPrepared);const boundIcu=auditPostgresNotices(options('bound-icu-tool'));assert.equal(boundIcu.native.find(r=>r.path==='bin/icutu77.dll').embeddedIdentity.version,'77.1');assert.equal(boundIcu.gaps.some(g=>g.path==='bin/icutu77.dll'),false);assert.equal(boundIcu.distributionReady,false);
for(const [index,observation] of [null,false,[],{...icuPrepared.icuToolIdentity,bytes:-1},{...icuPrepared.icuToolIdentity,identity:[]}].entries()){savePrepared({...icuPrepared,icuToolIdentity:observation});assert.throws(()=>auditPostgresNotices(options('invalid-icu-observation-'+index)),/Invalid ICU tool identity observation/);}
const wrongIcuObservation=structuredClone(icuPrepared);wrongIcuObservation.icuToolIdentity.identity.table.rva++;savePrepared(wrongIcuObservation);assert.throws(()=>auditPostgresNotices(options('different-icu-observation')),/Unbound\/different ICU tool/);
const wrongIcuHash=structuredClone(icuPrepared);wrongIcuHash.icuToolIdentity.sha256='e'.repeat(64);savePrepared(wrongIcuHash);assert.throws(()=>auditPostgresNotices(options('wrong-icu-observation-hash')),/Unbound\/different ICU tool/);
const missingIcu=structuredClone(icuPrepared);delete missingIcu.sources[0].identityFiles;savePrepared(missingIcu);assert.throws(()=>auditPostgresNotices(options('unbound-icu-source')),/Missing original ICU tool identity/);
const duplicateIcu=structuredClone(icuPrepared);duplicateIcu.sources[0].identityFiles[1]=duplicateIcu.sources[0].identityFiles[0];savePrepared(duplicateIcu);assert.throws(()=>auditPostgresNotices(options('duplicate-icu-source')),/Missing original ICU tool identity/);
const mutableIcu=structuredClone(icuPrepared);mutableIcu.sources[0].identityFiles[0].url='https://raw.githubusercontent.com/unicode-org/icu/main/'+mutableIcu.sources[0].identityFiles[0].sourcePath;savePrepared(mutableIcu);assert.throws(()=>auditPostgresNotices(options('mutable-icu-source')),/Invalid ICU tool identity source/);
const wrongIcu=structuredClone(icuPrepared);wrongIcu.sources[0].version='77.2';wrongIcu.sources[0].tag='release-77-2';wrongIcu.sources[0].tagChain[0].body.ref='refs/tags/release-77-2';
const headerFile=path.join(provenance,icuPrepared.sources[0].identityFiles[1].path),wrongHeader=Buffer.from('#define U_ICU_VERSION "77.2"\n');write(headerFile,wrongHeader);wrongIcu.sources[0].identityFiles[1].bytes=wrongHeader.length;wrongIcu.sources[0].identityFiles[1].sha256=sha(wrongHeader);savePrepared(wrongIcu);assert.throws(()=>auditPostgresNotices(options('wrong-icu-embedded-release')),/ICU tool embedded\/source versions differ/);
savePrepared(icuPrepared);assert.throws(()=>auditPostgresNotices(options('changed-icu-source')),/Changed notice\/payload/);write(headerFile,icuDeclarationTexts[1][1]);
const wrongDeclaration=Buffer.from('#define U_ICU_VERSION "77.2"\n');write(headerFile,wrongDeclaration);const mismatchedIcu=structuredClone(icuPrepared);mismatchedIcu.sources[0].identityFiles[1].bytes=wrongDeclaration.length;mismatchedIcu.sources[0].identityFiles[1].sha256=sha(wrongDeclaration);savePrepared(mismatchedIcu);assert.throws(()=>auditPostgresNotices(options('wrong-icu-version-declaration')),/Unexpected ICU tool identity declarations\/version/);write(headerFile,icuDeclarationTexts[1][1]);savePrepared(prepared);
savePrepared({...prepared,libxsltIdentity:null});assert.throws(()=>auditPostgresNotices(options('unbound-embedded-version')),/Unbound\/different libxslt/);savePrepared(prepared);
const badXslt=structuredClone(prepared);badXslt.sources[2].version='1.1.46';badXslt.sources[2].tag='v1.1.46';badXslt.sources[2].tagChain[0].body.ref='refs/tags/v1.1.46';savePrepared(badXslt);assert.throws(()=>auditPostgresNotices(options('different-embedded-version')),/embedded\/source versions differ/);savePrepared(prepared);
const missingDeclarations=structuredClone(prepared);missingDeclarations.sources[2].identityFiles=[];savePrepared(missingDeclarations);assert.throws(()=>auditPostgresNotices(options('missing-xslt-declarations')),/original libxslt identity/);savePrepared(prepared);
const shadow=Buffer.from('# Selected GNUmakefile intentionally has no program declaration\n');write(path.join(modules,'src/test/isolation/GNUmakefile'),shadow);saveBuild({...build,files:[...build.files,{path:'src/test/isolation/GNUmakefile',archivePath:'postgres-'+pgCommit+'/src/test/isolation/GNUmakefile',bytes:shadow.length,sha256:sha(shadow)}]});
const ignored=auditPostgresNotices(options('ignored-companion'));assert.equal(ignored.native.find(r=>r.path==='lib/pgxs/src/test/isolation/isolationtester.exe').component,null);saveBuild(build);
assert.ok(report.gaps.some(g=>g.path==='lib/system_stats.dll'));assert.ok(report.gaps.some(g=>g.component==='GNU libraries'));
assert.deepEqual(fs.readFileSync(path.join(fixture,'audit/licenses/upstream/icu/LICENSE')),original);
assert.throws(()=>auditPostgresNotices(options('audit')),/Output already exists/);
for(const input of [runtime,provenance,gnu,modules]){
  const output=path.join(process.platform==='win32'?input.toUpperCase():input,'nested-output');
  assert.throws(()=>auditPostgresNotices({...options('overlap'),output}),/Output overlaps/);assert.equal(fs.existsSync(path.join(input,'nested-output')),false);
}
fs.symlinkSync(provenance,path.join(fixture,'linked-originals'),process.platform==='win32'?'junction':'dir');
assert.throws(()=>auditPostgresNotices({...options('linked'),provenance:path.join(fixture,'linked-originals')}),/Linked/);
assert.equal(fs.existsSync(path.join(fixture,'linked')),false);
const changed=Buffer.concat([image,Buffer.from([1])]);write(path.join(runtime,'bin/icuuc77.dll'),changed);
assert.throws(()=>auditPostgresNotices(options('changed-native')),/Changed notice\/payload/);write(path.join(fixture,'changed-native-retained.bin'),changed);write(path.join(runtime,'bin/icuuc77.dll'),image);
write(path.join(runtime,'unlisted.txt'),'Unlisted fixture');assert.throws(()=>auditPostgresNotices(options('unlisted')),/roster differs/);fs.renameSync(path.join(runtime,'unlisted.txt'),path.join(fixture,'unlisted-retained.txt'));
savePrepared({...prepared,postgresMarker:{...prepared.postgresMarker,archiveSha256:'d'.repeat(64)}});assert.throws(()=>auditPostgresNotices(options('wrong-payload')),/another payload/);savePrepared(prepared);
savePrepared({...prepared,versionEvidence:null});assert.throws(()=>auditPostgresNotices(options('unbound-version')),/Missing byte-bound native version evidence/);savePrepared(prepared);
const bad=structuredClone(prepared);bad.sources[0].tag='main';savePrepared(bad);assert.throws(()=>auditPostgresNotices(options('mutable-ref')),/exact upstream/);savePrepared(prepared);
const broken=structuredClone(prepared);broken.sources[0].tagChain[0].body.object.sha='e'.repeat(40);savePrepared(broken);assert.throws(()=>auditPostgresNotices(options('wrong-tag-commit')),/Source commit/);savePrepared(prepared);
// Windows opens the device for a reserved name with spaces before its extension, too.
for(const sourcePath of ['../escape','LICENSE:stream','NUL.txt','LICENSE.','NUL .txt','licenses/com1  .txt','LPT³ .md']){
  const escaped=structuredClone(prepared);escaped.sources[0].files[0].sourcePath=sourcePath;savePrepared(escaped);assert.throws(()=>auditPostgresNotices(options('unsafe-'+sha(Buffer.from(sourcePath)).slice(0,8))),/Unsafe notice path/);
}savePrepared(prepared);
write(path.join(provenance,'icu/LICENSE'),'Changed text');assert.throws(()=>auditPostgresNotices(options('changed-license')),/Changed notice\/payload/);write(path.join(provenance,'icu/LICENSE'),original);
const wrongVersion=Buffer.from(JSON.stringify([{file:'icuuc77.dll',fileVersion:'78, 1, 0, 0'},{file:'libxslt.dll',fileVersion:null},{file:'icutu77.dll',fileVersion:null}]));write(path.join(provenance,'versions.json'),wrongVersion);savePrepared({...prepared,versionEvidence:{path:'versions.json',bytes:wrongVersion.length,sha256:sha(wrongVersion)}});assert.throws(()=>auditPostgresNotices(options('wrong-resource-version')),/resource version differs/);write(path.join(provenance,'versions.json'),versionBytes);savePrepared(prepared);
savePrepared({...prepared,nativeFiles:[...prepared.nativeFiles,...prepared.nativeFiles]});assert.throws(()=>auditPostgresNotices(options('duplicate-version-binary')),/Duplicate version-bound/);savePrepared(prepared);
saveBuild({...build,modules:[...build.modules,{name:'system_stats',sourcePath:'unproven',declaration:'MODULES',logicalLine:1}]});assert.throws(()=>auditPostgresNotices(options('invented-module')),/Module declarations differ/);saveBuild(build);
write(path.join(modules,makeInputs[0][0]),'Changed declaration');assert.throws(()=>auditPostgresNotices(options('changed-build-source')),/Changed notice\/payload/);write(path.join(modules,makeInputs[0][0]),makeInputs[0][1]);
assert.deepEqual(fs.readFileSync(path.join(fixture,'audit/licenses/upstream/icu/LICENSE')),original);
assert.equal(fs.existsSync(path.join(fixture,'wrong-resource-version')),false);
console.log('PostgreSQL notice contracts: raw preservation, full roster/hash ownership, literal/symbolic module candidates, unknown vendor modules, exact tags/resources, tamper/link/overlap/ADS/reserved path and output reuse refusals passed. Fixture: '+fixture);

test('case-folded stamp entries cannot stand in for a different physical spelling', () => {
  const renamed = structuredClone(mark);
  renamed.files.find(row => row.path === 'vendor.txt').path = 'Vendor.txt';
  const marker = path.join(runtime, 'barkdown-postgres.json');
  json(marker, renamed);
  const args = options('different-stamp-spelling');
  try {
    assert.throws(() => auditPostgresNotices(args), /Payload roster differs/);
    assert.equal(fs.existsSync(args.output), false);
  } finally { write(marker, markBytes); }
});

// One payload gives one audit, whatever language the machine is set to. A Czech host sorts "ch" after "h", so an order
// taken from the host's language lists the carried America/Chicago zone after America/Hermosillo there and before it
// elsewhere, and a reviewed audit.json (its payload, native and gap rows) no longer matches another machine's.
test('the notice audit lists the payload in one order whatever the host language', () => {
  const zones = ['share/timezone/America/Hermosillo', 'share/timezone/America/Chicago', 'share/timezone/America/Indiana/Knox'];
  const order = ['share/timezone/America/Chicago', 'share/timezone/America/Hermosillo', 'share/timezone/America/Indiana/Knox'];
  const marker = path.join(runtime, 'barkdown-postgres.json'), zoneBytes = Buffer.from('TZif fixture');
  for (const zone of zones) write(path.join(runtime, zone), zoneBytes);
  const stamped = structuredClone(mark);
  stamped.files.push(...zones.map(zone => ({ path: zone, bytes: zoneBytes.length, sha256: sha(zoneBytes) })));
  json(marker, stamped);
  savePrepared({ ...prepared, postgresMarker: { ...prepared.postgresMarker, sha256: sha(fs.readFileSync(marker)) } });
  const runIn = locale => {
    const env = { ...process.env, LC_ALL: locale, LC_COLLATE: locale, LANG: locale };
    return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e',
      `import { auditPostgresNotices } from ${JSON.stringify(new URL('./audit-postgres-notices.mjs', import.meta.url).href)};
       const report = auditPostgresNotices(${JSON.stringify(options('host-language-' + locale))});
       console.log(JSON.stringify({ locale: Intl.Collator().resolvedOptions().locale,
         zones: report.payload.map(row => row.path).filter(file => file.startsWith('share/timezone/')) }));`],
      { encoding: 'utf8', env }));
  };
  try {
    assert.deepEqual(runIn('en_US.UTF-8').zones, order);
    const czech = runIn('cs_CZ.UTF-8');
    // Windows takes its language from the system, not the environment; there the host's own run above is the check.
    if (czech.locale.startsWith('cs')) assert.deepEqual(czech.zones, order, 'a Czech-language host lists the payload in the same order');
  } finally {
    for (const zone of zones) fs.rmSync(path.join(runtime, zone));
    fs.rmSync(path.join(runtime, 'share'), { recursive: true });
    write(marker, markBytes); savePrepared(prepared);
  }
});
