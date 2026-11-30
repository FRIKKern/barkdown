const fs=require('fs'),path=require('path'),{chromium}=require('../app/tests/lib/playwright.mjs');
exports.launch=()=>chromium.launch({headless:true,...(process.env.BARKDOWN_BROWSER_CHANNEL?{channel:process.env.BARKDOWN_BROWSER_CHANNEL}:{})});
// Concept workspace with demo identity and lucide icons, shared by the concept suites.
let shell;
exports.workspacePage=page=>{
 if(!shell){
  const fragment=require('../scripts/demo-identity.cjs').fill(fs.readFileSync(path.resolve(__dirname,'../concepts/workspace.html'),'utf8'));
  const icons=fs.readFileSync(path.join(path.dirname(require.resolve('lucide/package.json')),'dist/umd/lucide.min.js'),'utf8');
  shell='<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;background:#191b18}</style><script>'+icons+'</script></head><body>'+fragment+'</body></html>';
 }
 return page.setContent(shell);
};
