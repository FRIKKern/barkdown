// This branch only: one block at a time is added to a paper on this run's own server, once with the fingerprint of
// the paper's text and once with the fingerprint of its blocks. Prints each answer; the content is made up.
import { ownedServer } from '../lib/bp-runner.mjs';
import { publishFixture, para, text } from '../lib/paper-fixture.mjs';
const own = ownedServer();
const slug = 'save-cases-lighthouse', scope = '/w/default/p/default', row = `/paper/${slug}`;
publishFixture({ slug, title: 'Lighthouse keepers inventory', description: 'Disposable paper that takes one block at a time and gives it back again.', blocks: [
  { type: 'heading', level: 1, text: 'Lighthouse keepers inventory' }, para('A plain first paragraph.')] });
const headers = { authorization: 'Bearer ' + own.token, accept: 'application/json' };
async function read(mode) {
  const route = mode === 'text' ? `${scope}/papers/${slug}/source?format=bpml&perspective=raw&dataset=${own.dataset}`
    : `${scope}/v1/data/doc/${own.dataset}${row}?perspective=raw&bpmlView=blocks`;
  const r = await fetch(own.server + route, { headers: { ...headers, accept: '*/*' } });
  await r.text();
  return { status: r.status, rev: Number(r.headers.get('x-paper-rev')), view: r.headers.get('x-bpml-view') };
}
async function ops(proof, list) {
  const request = { ifRev: proof.rev, ...(proof.view ? { bpmlView: proof.view } : {}), ops: list };
  const r = await fetch(`${own.server}/v1/plugins/bulldocs/papers/${slug}/ops`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(request) });
  let error = null; try { error = JSON.parse(await r.text()).error; } catch {}
  return { status: r.status, code: error?.code, message: error?.message };
}
const item = (value, extra = {}) => ({ content: text(value), ...extra });
const cases = {
  paragraph: para('Another paragraph.'), 'empty paragraph': { type: 'paragraph', content: [] }, 'empty paragraph, text form': { type: 'paragraph', text: '' },
  'heading 1': { type: 'heading', level: 1, text: 'Filled' }, 'heading 4': { type: 'heading', level: 4, text: 'Four hashes' }, 'empty heading': { type: 'heading', level: 1, text: '' },
  'flat checklist': { type: 'list', ordered: false, task: true, items: [item('first', { checked: false })] },
  'nested checklist': { type: 'list', ordered: false, task: true, items: [item('first', { checked: false, children: [{ type: 'list', ordered: false, task: true, items: [item('second', { checked: true })] }] })] },
  link: { type: 'paragraph', content: [{ type: 'text', value: 'Edit ' }, { type: 'link', href: 'https://new.example.org/page', children: text('the link') }, { type: 'text', value: ' in place.' }] },
  image: { type: 'image', src: own.server + '/media/files/red.png', alt: 'red-square' },
};
let n = 0;
for (const [name, block] of Object.entries(cases)) for (const mode of ['text', 'blocks']) {
  try {
    const before = await read(mode), id = `case-${++n}`;
    const saved = await ops(before, [{ op: 'append-block', block: { id, ...block } }]);
    console.log(`${name} | ${mode} | read ${before.status}${before.view ? '' : ', no fingerprint'} | save ${saved.status} | ${saved.code || ''} | ${saved.message || ''}`);
    if (saved.status === 200) {
      const undone = await ops(await read('blocks'), [{ op: 'remove-block', id }]);
      if (undone.status !== 200) console.log(`${name} | ${mode} | taking it out again ${undone.status} | ${undone.code || ''} | ${undone.message || ''}`);
    }
  } catch (error) { console.log(`${name} | ${mode} | ${error?.message || error}`); }
}
