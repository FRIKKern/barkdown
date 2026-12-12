// Acknowledged goal snapshots. Worker destinations remain ordinary full conversations.
import { el, esc } from './ui.js';
import { openDialog, reuseDialog, dismissDialog } from './dialogs.js';
import { openProviderLogin } from './provider-login.js';
import { errorText, refusedForGood } from '../../shared/error-code.js';
const states = { planned:'Ready to start', active:'In progress', paused:'Paused', cancelled:'Cancelled', expired:'Time window ended', review:'Ready for review', completed:'Completed' };
const tasks = { pending:'Waiting', running:'Running', interrupted:'Needs reconciliation', failed:'Failed', cancelled:'Stopped', review:'Result to review', completed:'Reviewed' };

const views = new WeakMap();
export function openGoalView({ owner, service, openChat, openAuthentication, onSaved = () => {} }) {
  // Goals already open for this chat are shown again, not stacked; open for another chat (the control API switched
  // chats under them), they close first.
  const key = JSON.stringify([owner.profileId, owner.generation, owner.chatId]);
  const same = reuseDialog('.bw-goals', node => node.dataset.owner === key);
  if (same) return views.get(same);
  const stale = reuseDialog('.bw-goals');
  if (stale) dismissDialog(stale);
  const captured = Object.freeze({ ...owner }), previousFocus = document.activeElement;
  const node = el(`<section class="bw-sheet bw-goals" role="dialog" aria-modal="true" aria-label="Conversation goals"><header><div><h2>Conversation goals</h2><p>Bounded work, with each worker in a full side chat.</p></div><button data-close aria-label="Close goals">×</button></header><div class="bw-goal-error" role="alert" hidden></div><main data-content><p>Loading goals…</p></main><footer><span>Work continues while Barkdown is open and the computer is awake. Deadlines use the clock.</span><button data-refresh>Refresh</button></footer></section>`);
  node.dataset.owner = key;
  let disposed = false, busy = false, revision = 0, goals = [], unsubscribe;
  const q = selector => node.querySelector(selector);
  const closeDialog = openDialog(node, { onDismiss: () => close() });
  function close() { disposed = true; unsubscribe?.(); closeDialog(); previousFocus?.focus(); }
  q('[data-close]').onclick = close;
  function error(message) { q('.bw-goal-error').hidden = !message; q('.bw-goal-error').textContent = message || ''; }
  // The warning a change left when Barkdown could not confirm it; it stands until the next change, and a later read
  // that fails adds to it instead of replacing it.
  let unconfirmed = '';
  // One polite line says what a change is doing and then that it was done, once per change; a background update
  // says nothing. A failure speaks only through the alert above it.
  const status = el('<p class="bw-goal-status" role="status" aria-live="polite" aria-atomic="true"></p>');
  q('.bw-goal-error').after(status);
  const say = text => { if (!disposed) status.textContent = text || ''; };
  // While a change runs, the buttons that change goals read as unavailable (the CSS dims them) and a second press does
  // nothing. Worker chats and sign-in help change no goal, so they stay available and are not marked.
  const paintBusy = () => q('[data-content]').querySelectorAll('[data-command],form button').forEach(button => busy ? button.setAttribute('aria-disabled', 'true') : button.removeAttribute('aria-disabled'));
  // A change that failed may still have landed (only a refusal for good says it did not), so the goals are read again
  // and the message never claims either way more than Barkdown knows. `landed` is a first step known to have been done
  // (a goal created before its start failed): then a refusal for good does not say that nothing was changed.
  function failureText(e, reread, landed) {
    const text = errorText(e).trim() || 'The change did not complete.';
    if (refusedForGood(e)) return `${text} ${landed ? landed.refused : 'Nothing was changed.'}`;
    const unsure = landed ? landed.unsure : 'Barkdown could not confirm whether the change was made.';
    return reread === 'shown' ? `${text} ${unsure} The goals below were read again and show where things stand.`
      : reread === 'overtaken' ? `${text} ${unsure} Choose Refresh to check where things stand.`
      : `${text} ${unsure} Barkdown could not read the goals again, so what is shown may be out of date. Choose Refresh to check.`;
  }
  async function invoke(operation, { doing = 'Saving…', done = 'Saved.', partly } = {}) {
    if (busy || disposed) return;
    busy = true; unconfirmed = ''; error(''); node.setAttribute('aria-busy','true'); paintBusy(); say(doing);
    let failure = null; const step = { landed: false };
    try { await operation(step); } catch (e) { failure = e; }
    if (disposed) return;
    const reread = await refresh();
    if (disposed) return;
    busy = false; node.removeAttribute('aria-busy'); paintBusy();
    if (failure) { say(''); const text = failureText(failure, reread, step.landed ? partly : null); if (!refusedForGood(failure)) unconfirmed = text; error(text); }
    else { say(typeof done === 'function' ? done() : done); onSaved(); }
  }
  // Resolves 'shown' once this request's goals are shown, 'overtaken' when a newer request keeps its answer out (that
  // newer read may still fail, so it is not counted as read again), and 'failed' when the read failed.
  async function refresh() {
    const request = ++revision;
    try { const result = await service.list(captured); if (disposed || request !== revision) return 'overtaken'; goals = result; render(); return 'shown'; }
    catch (e) { if (!disposed && request === revision) error([unconfirmed, e.message || String(e)].filter(Boolean).join(' ')); return 'failed'; }
  }
  q('[data-refresh]').onclick = () => { refresh(); };
  const doing = { start:'Starting the goal…', resume:'Resuming the goal…', pause:'Pausing the goal…', cancel:'Cancelling the goal…', reconcileTermination:'Checking worker shutdown…' };
  const done = { start:'Goal started.', resume:'Goal resumed.', pause:'Goal paused.', cancel:'Goal cancelled.', reconcileTermination:'Worker shutdown checked.' };
  const reviewDone = { accept:'Work accepted.', retry:'Retry recorded.', reject:'Unresolved result recorded.' };
  // Which control a focused element is, so focus lands on the same one after the list is drawn again.
  function controlKey(c) {
    const form = c.closest('form');
    const place = form?.dataset.review ? 'review:' + form.dataset.review : form?.hasAttribute('data-complete') ? 'complete' : form?.hasAttribute('data-create') ? 'create' : '';
    const what = c.tagName === 'SUMMARY' ? 'summary' : c.dataset.command ? 'command:' + c.dataset.command : c.dataset.chat ? 'chat:' + c.dataset.chat
      : c.name ? `${c.tagName}:${c.name}:${c.tagName === 'BUTTON' ? c.value : ''}` : c.hasAttribute('data-create-label') ? 'create' : 'text:' + c.textContent.trim();
    return [c.closest('[data-goal]')?.dataset.goal || 'new', c.closest('[data-task]')?.dataset.task || '', place, what].join('|');
  }
  let shown = new Set(); // the goals the list showed last, so a goal made from the New goal form can take focus
  const reviewFields = () => '<label>What did you verify?<textarea name="note" required rows="2"></textarea></label><label>Evidence references, one per line<textarea name="evidence" required rows="2" placeholder="Test result, saved revision, or artifact path"></textarea></label>';
  const evidence = form => { const data = new FormData(form); return { note:data.get('note'), evidence:String(data.get('evidence')).split('\n').map(s=>s.trim()).filter(Boolean) }; };
  function taskHtml(goal, task) {
    const attempt = task.attempts.at(-1), terminal = ['expired','cancelled','completed'].includes(goal.status);
    const waiting = task.status==='pending' && task.dependsOn.some(id=>goal.tasks.find(t=>t.id===id)?.status!=='completed');
    const pendingTermination = task.status==='interrupted' && !attempt?.stoppedAt;
    const coordinator = task.role && task.role !== 'worker';
    const description = coordinator ? task.role === 'plan' ? 'Plan three bounded worker assignments from this goal.' : task.role === 'review' ? `Review the observed result for ${task.reviewOf?.taskId || 'a worker'}.` : 'Summarize reviewed outcomes, evidence and limits.' : task.prompt;
    const personReview = goal.mode !== 'coordinated' || task.needsPerson || ['interrupted','failed','cancelled'].includes(task.status) || goal.status === 'paused';
    return `<article class="bw-goal-task" data-task="${esc(task.id)}"><div class="bw-goal-task-head"><button data-chat="${esc(task.chatId)}">${esc(task.title || task.chatTitle || task.id)} ↗</button><span class="bw-goal-state" data-state="${esc(task.status)}">${esc(terminal&&task.status==='pending'?'Not started':waiting?'Waiting for reviewed dependency':tasks[task.status])}</span></div><p>${esc(description)}</p><p class="bw-goal-context">${esc(task.context.provider)}${task.context.model?' · '+esc(task.context.model):''}${task.context.effort?' · '+esc(task.context.effort):''} · ${esc(task.context.folder || 'No working folder')}</p>
      ${!['completed','pending'].includes(task.status)&&attempt?.progress?.text?`<p class="bw-goal-progress">${esc(attempt.progress.text)}</p>`:''}${['completed','pending'].includes(task.status)&&task.review?.note?`<p class="bw-goal-reason">${task.status==='completed'?(task.review?.actor==='coordinator'?'Coordinator reviewed':task.review?.actor==='system'?'Recorded':'Verified'):'Reviewed for retry'}: ${esc(task.review.note)}</p>`:attempt?.reason&&task.status!=='completed'?`<p class="bw-goal-reason">${esc(attempt.reason)}</p>`:''}${attempt?.result?.text?`<details><summary>Observed result</summary><pre>${esc(attempt.result.text)}</pre></details>`:''}
      ${pendingTermination?'<p class="bw-goal-reason">Provider termination is not confirmed. Check shutdown before reconciling or retrying.</p><button data-command="reconcileTermination">Check worker shutdown</button>':personReview&&['review','interrupted','failed','cancelled'].includes(task.status)?`<details class="bw-goal-review"><summary>Review evidence and effects</summary><form data-review="${esc(task.id)}">${reviewFields()}<div class="bw-goal-actions">${!coordinator&&['review','interrupted'].includes(task.status)?'<button name="decision" value="accept" class="primary">Accept verified work</button>':''}${!terminal?'<button name="decision" value="retry">Reconciled; retry remaining work</button>':''}<button name="decision" value="reject">Record unresolved result</button></div></form></details>`:''}</article>`;
  }
  function render() {
    const fieldKey = field => [field.closest('[data-goal]')?.dataset.goal || 'new',field.closest('form')?.dataset.review || 'goal',field.name].join('|');
    const drafts = new Map([...node.querySelectorAll('textarea,input,select')].map(field=>[fieldKey(field),field.value]));
    // Focus is carried over only from inside the list, and only as it is now: someone who moved elsewhere while an
    // answer was on its way stays there.
    const active = document.activeElement, content = q('[data-content]');
    const focus = content.contains(active) && active.matches('textarea,input,select,button,summary') ? {key:controlKey(active),goal:active.closest('[data-goal]')?.dataset.goal || null,text:active.matches('textarea,input'),start:active.selectionStart,end:active.selectionEnd} : null;
    const scroll = q('[data-content]').scrollTop;
    const before = shown; shown = new Set(goals.map(goal => goal.id));
    if (focus && !focus.goal) focus.goal = goals.find(goal => !before.has(goal.id))?.id || null;
    const openDetails = new Set([...node.querySelectorAll('details[open]')].map(detail=>[detail.closest('[data-goal]')?.dataset.goal || 'new',detail.closest('[data-task]')?.dataset.task || '',detail.className].join('|')));
    q('[data-content]').innerHTML = `${goals.map(goal=>`<section class="bw-goal-card" data-goal="${esc(goal.id)}"><div class="bw-goal-heading"><h3>${esc(goal.objective)}</h3><span class="bw-goal-state" data-state="${esc(goal.status)}">${esc(states[goal.status])}</span></div><p class="bw-goal-deadline">Deadline ${esc(new Date(goal.deadline).toLocaleString())} · ${goal.tasks.filter(t=>(!t.role||t.role==='worker')&&t.status==='completed').length} of ${goal.mode==='coordinated'?3:goal.tasks.length} workers reviewed</p>${goal.reason?`<p>${esc(goal.reason)}</p>`:''}${goal.status==='completed'&&goal.review?.note?`<p class="bw-goal-reason">${esc(goal.review.note)}</p>`:''}<div class="bw-goal-actions">${['planned','paused'].includes(goal.status)?`<button class="primary" data-command="start">${goal.status==='paused'?'Resume':'Start'}</button>`:''}${goal.status==='active'?'<button data-command="pause">Pause</button>':''}${!['completed','cancelled','expired'].includes(goal.status)?'<button data-command="cancel">Cancel goal</button>':''}</div>${goal.tasks.map(t=>taskHtml(goal,t)).join('')}${goal.status==='review'?`<form data-complete>${reviewFields()}<button class="primary">Mark verified goal complete</button></form>`:''}</section>`).join('')}
      <details class="bw-goal-create" ${goals.length?'':'open'}><summary>New goal</summary><form data-create><label>Goal<textarea name="objective" rows="3" required placeholder="What should this conversation accomplish?"></textarea></label><label>Time window in minutes<input name="minutes" type="number" min="1" max="10080" value="60" required></label><label>Planning<select name="planning" aria-label="Planning"><option value="coordinated">Coordinator plans the work</option><option value="manual">I’ll assign three workers</option></select></label><p>The coordinator plans and reviews three full worker conversations using this conversation’s folder and model choices. Uncertain results pause for your review.</p><fieldset data-assignments hidden disabled>${[1,2,3].map(n=>`<label>Worker ${n} assignment<textarea name="worker${n}" rows="2" required></textarea></label>`).join('')}</fieldset><button class="primary" data-create-label>Plan and start</button></form></details>`;
    for (const goal of goals) for (const task of goal.tasks) {
      const provider = task.attempts.at(-1)?.result?.authProvider;
      if (task.status !== 'failed' || !['api','claude','codex'].includes(provider)) continue;
      const card = [...node.querySelectorAll('[data-task]')].find(item => item.dataset.task === task.id && item.closest('[data-goal]').dataset.goal === goal.id);
      const help = el(`<button type="button">${provider === 'api' ? 'Check API key' : 'Sign-in help'}</button>`);
      help.onclick = () => { if (provider === 'api' && !openAuthentication) return error('Open Settings → Assistant to check the API key.'); close(); if (openAuthentication) openAuthentication(captured, provider); else openProviderLogin(provider); };
      card?.append(help);
    }
    node.querySelectorAll('[data-chat]').forEach(button=>button.onclick=()=>{ const id=button.dataset.chat; close(); openChat(captured,id); });
    node.querySelectorAll('[data-command]').forEach(button=>button.onclick=()=>{ const command=button.dataset.command, verb=command==='start'&&button.textContent.trim()==='Resume'?'resume':command; invoke(()=>service.command(captured,button.closest('[data-goal]').dataset.goal,command,button.closest('[data-task]')?{taskId:button.closest('[data-task]').dataset.task}:undefined),{doing:doing[verb],done:done[verb]}); });
    node.querySelectorAll('[data-review]').forEach(form=>form.onsubmit=event=>{ event.preventDefault(); const decision=event.submitter?.value; if(decision) invoke(()=>service.command(captured,form.closest('[data-goal]').dataset.goal,'reviewTask',{taskId:form.dataset.review,accepted:decision==='accept',retry:decision==='retry',...evidence(form)}),{doing:'Recording your review…',done:reviewDone[decision]}); });
    node.querySelectorAll('[data-complete]').forEach(form=>form.onsubmit=event=>{ event.preventDefault(); invoke(()=>service.command(captured,form.closest('[data-goal]').dataset.goal,'complete',evidence(form)),{doing:'Marking the goal complete…',done:'Goal marked complete.'}); });
    q('[data-create]').onsubmit=event=>{ event.preventDefault(); const data=new FormData(event.currentTarget), manual=data.get('planning')==='manual'; invoke(async step=>{ const goal=await service.create(captured,{objective:data.get('objective'),durationMinutes:Number(data.get('minutes')),...(manual?{assignments:[1,2,3].map(n=>({title:`Worker ${n}`,prompt:data.get(`worker${n}`)}))}:{mode:'coordinated'})}); step.landed=true;
      // The goal's deadline runs from its creation, so its start is sent even when the sheet was closed meanwhile;
      // only the closed sheet's own form is left alone.
      if(!disposed){ q('[data-create]').reset(); q('.bw-goal-create').open=false; } if(!manual) await service.command(captured,goal.id,'start'); },{doing:manual?'Creating the goal…':'Planning and starting the goal…',done:manual?'Goal created. Start it when you are ready.':'Goal planned and started.',partly:{refused:'The goal was created, but it was not started.',unsure:'The goal was created. Barkdown could not confirm whether it was started.'}}); };
    node.querySelectorAll('details').forEach(detail=>{if(openDetails.has([detail.closest('[data-goal]')?.dataset.goal || 'new',detail.closest('[data-task]')?.dataset.task || '',detail.className].join('|')))detail.open=true;});
    node.querySelectorAll('textarea,input,select').forEach(field=>{const key=fieldKey(field);if(drafts.has(key))field.value=drafts.get(key);});
    const planning=q('[name="planning"]'), assignments=q('[data-assignments]');
    planning.onchange=()=>{ const manual=planning.value==='manual'; assignments.hidden=!manual; assignments.disabled=!manual; q('[data-create-label]').textContent=manual?'Create planned goal':'Plan and start'; }; planning.onchange();
    node.querySelectorAll('[data-command="start"]').forEach(button=>{const goal=goals.find(g=>g.id===button.closest('[data-goal]').dataset.goal);if(goal.tasks.some(t=>['running','interrupted'].includes(t.status)||t.needsPerson)){button.disabled=true;button.title='Reconcile interrupted workers before resuming';}});
    paintBusy();
    if (focus) restoreFocus(focus);
    q('[data-content]').scrollTop=scroll;
  }
  // The same control when it is still there; otherwise (Start became Pause, a review was settled) the goal's first
  // action, then its heading, then the sheet's heading: never the page behind the sheet.
  function restoreFocus(focus) {
    const content = q('[data-content]');
    const same = [...content.querySelectorAll('textarea,input,select,button,summary')].find(c => controlKey(c) === focus.key && !c.disabled && !c.closest('[hidden],details:not([open]) > :not(summary)'));
    if (same) {
      same.focus({ preventScroll: true });
      if (focus.text && same.setSelectionRange && same.type !== 'number') same.setSelectionRange(focus.start, focus.end);
      return;
    }
    const card = focus.goal ? [...content.querySelectorAll('[data-goal]')].find(c => c.dataset.goal === focus.goal) : null;
    const target = card?.querySelector(':scope > .bw-goal-actions button:not([disabled])') || card?.querySelector('h3') || q('h2');
    if (!target.matches('button')) target.tabIndex = -1;
    target.focus({ preventScroll: true });
  }
  if(service.subscribe) unsubscribe=service.subscribe(captured,refresh);
  refresh(); q('[data-close]').focus();
  node.addEventListener('keydown',event=>{ if(event.key!=='Tab') return; const controls=[...node.querySelectorAll('button,input,textarea,select,summary')].filter(e=>!e.disabled&&e.getClientRects().length); if(!controls.length)return; if(event.shiftKey&&document.activeElement===controls[0]){event.preventDefault();controls.at(-1).focus();}else if(!event.shiftKey&&document.activeElement===controls.at(-1)){event.preventDefault();controls[0].focus();} });
  const view = {close,refresh};
  views.set(node, view);
  return view;
}
