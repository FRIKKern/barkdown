import { sourceHash } from './visual-core.mjs';
import assert from 'node:assert/strict';
import { comparePixels, pairFrames } from './visual-diff.mjs';
const frame=(w=64,h=64)=>({width:w,height:h,data:Buffer.alloc(w*h*4,255)});
const a=frame(),b=frame();assert.equal(comparePixels(a,b).changedRatio,0);
b.data[0]=250;assert.equal(comparePixels(a,b).kind,'within-tolerance');
for(let y=10;y<30;y++)for(let x=10;x<30;x++)b.data[(y*64+x)*4]=0;
assert.equal(comparePixels(a,b).kind,'review-required');assert.ok(comparePixels(a,b).hotTiles.length);
assert.equal(comparePixels(a,frame(63,64)).kind,'dimensions');
// Edge smoothing that moves 2 px of a full tour frame (side-chat/open, backlog 140) is reported, not sent to review:
// far below 0.1% of the frame and far below 5% of any 32 px tile. Moving a selected row (2 009 px in one place) is.
{const w=1100,h=740,wide=()=>frame(w,h),before=wide(),aa=wide(),row=wide();
 for(const x of [400,401])aa.data[(300*w+x)*4]=120;
 const smoothing=comparePixels(before,aa);assert.equal(smoothing.kind,'small-difference');assert.equal(smoothing.hotTiles.length,0);
 for(let y=200;y<232;y++)for(let x=300;x<363;x++)row.data[(y*w+x)*4]=0;
 assert.equal(comparePixels(before,row).kind,'review-required');}
console.log('Visual diff: identical images, low color noise, localized deletion and resize checked.');

assert.equal(sourceHash(Buffer.from('line\r\n')),sourceHash(Buffer.from('line\n')),'checkout line endings must not trigger false regressions');

const planned={step:'planned',file:'old-plan'},running={step:'running',file:'old-run'};
const added={step:'new-goal',file:'new-form'},newPlan={step:'planned',file:'new-plan'},newRun={step:'running',file:'new-run'};
assert.deepEqual(pairFrames([added,newPlan,newRun],[planned,running]).map(p=>[p.step,p.before?.file,p.after?.file]),[
 ['new-goal',undefined,'new-form'],['planned','old-plan','new-plan'],['running','old-run','new-run']
]);
assert.deepEqual(pairFrames([newRun],[planned,running]),[
 {step:'running',before:running,after:newRun},{step:'planned',before:planned,after:null}
]);
assert.deepEqual(pairFrames([], [planned]),[{step:'planned',before:planned,after:null}]);
assert.throws(()=>pairFrames([planned,planned]),/unique/);
assert.throws(()=>pairFrames([], [running,running]),/unique/);
console.log('Visual step matching: insertion, reordering, deletion and duplicate identities checked.');
