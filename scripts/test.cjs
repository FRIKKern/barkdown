const fs=require('fs'),path=require('path'),{spawnSync}=require('child_process');
const root=path.resolve(__dirname,'..'),timeoutMs=120000;fs.mkdirSync(path.join(root,'test-results'),{recursive:true});
const suites=[
 ['host-profile.test.mjs',['--test',path.join(__dirname,'host-profile.test.mjs')]],
 ...require('./concept-suites.cjs').map(file=>[file,[path.join(root,'tests',file)]])
];
for(const [file,args] of suites){
 const result=spawnSync(process.execPath,args,{cwd:root,encoding:'utf8',timeout:timeoutMs,env:process.env});
 process.stdout.write(result.stdout||'');process.stderr.write(result.stderr||'');
 fs.writeFileSync(path.join(root,'test-results',file+'.log'),(result.stdout||'')+(result.stderr||''));
 // A raw spawnSync ETIMEDOUT error omits which check hung, so name the file and the reason.
 if(result.error?.code==='ETIMEDOUT'){console.error(file+' timed out after '+timeoutMs/1000+' s');process.exit(1);}
 if(result.signal){console.error(file+' was killed by '+result.signal);process.exit(1);}
 if(result.error||result.status!==0){console.error(result.error||file+' failed');process.exit(1);}
}console.log('All host profile, concept and handoff checks passed.');
