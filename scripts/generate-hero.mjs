// One Paper edit, drawn in the neutral BarkUI palette. Times are seconds into the same loop.
// Each track's ordinary (unanimated) declaration is its finished pose, including the transcript scroll.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const file = name => fileURLToPath(new URL('../' + name, import.meta.url));
const font = name => readFileSync(file(`docs/images/brand/fonts/${name}-var-latin.woff2`)).toString('base64');
const colors = {
  //                   light       dark
  paper:             ['#ffffff', '#181818'],
  rail:              ['#f7f7f7', '#121212'],
  ink:               ['#141414', '#ededed'],
  muted:             ['#606060', '#b3b3b3'],
  line:              ['#d4d4d4', '#2d2d2d'],
  edge:              ['#c1c1c1', '#444444'],
  input:             ['#888888', '#777777'],
  selected:          ['#e7e7e7', '#2c2c2c'],
  user:              ['#efefef', '#333333'],
  bot:               ['#ffffff', '#1f1f1f'],
  pressed:           ['#484848', '#bdbdbd'],
  green:             ['#188249', '#3fcf8e'],
  wash:              ['#eff8f2', '#192a23'],
  rose:              ['#e5577a', '#e5577a'],
  focus:             ['#fce9ee', '#372329'],
  fur:               ['#f8bd64', '#f8bd64'],
  ear:               ['#cb7831', '#c77834'],
  outline:           ['#542f1c', '#f1a750'],
  muzzle:            ['#ffe2aa', '#ffe2aa'],
  nose:              ['#30211c', '#30211c'],
  glint:             ['#ffffff', '#ffffff'],
};
const theme = index => 'svg{' + Object.entries(colors).map(([k, v]) => `--${k}:${v[index]}`).join(';') + '}';
const loop = 22;
const still = 18;
const send = 4.6, read = 5.4, insert = 10.6, reply = 14.1, reset = 20.6;
const scrollTime = .24, receipt = reset - 3.2 - scrollTime;
const step = 'steps(1,end)', glide = 'cubic-bezier(.2,.8,.2,1)';
const css = [];
const group = (cls, body) => `<g class="${cls}">${body}</g>`;
const at = (x, y, body) => `<g transform="translate(${x} ${y})">${body}</g>`;
const move = (y, x = 0) => `transform:translate(${x}px,${y}px)`;

function track(points) {
  const name = 'a' + css.length;
  let base;
  const frames = points.map(([time, value, easing = step], i) => {
    if (time > loop || (i && time <= points[i - 1][0])) throw Error(`Bad timeline in ${name} at ${time}`);
    if (time <= still) base = value;
    return `${+(time * 100 / loop).toFixed(5)}%{${value}${easing === step ? '' : ';animation-timing-function:' + easing}}`;
  });
  css.push(`.${name}{${base};animation:${name} ${loop}s ${step} infinite}@keyframes ${name}{${frames.join('')}100%{${points.at(-1)[1]}}}`);
  return name;
}
const off = 'opacity:0', on = 'opacity:1';
const show = (from, to, body) => group(track([...(from ? [[0, off]] : []), [from, on], [to, off]]), body);

// The list scrolls to make space. Cancel that motion on the incoming row so the
// message itself travels just 8 px, revealed from behind the preceding row.
function rise(time, top, scroll, body) {
  const fixed = track([[0, move(-scroll)], [time, move(-scroll), glide], [time + scrollTime, move(0)]]);
  const entrance = track([[0, move(8)], [time, move(8), glide], [time + .22, move(0)]]);
  return `<clipPath id="row${top}"><rect x="0" y="${top}" width="390" height="80"/></clipPath>
    <g clip-path="url(#row${top})">${group(fixed, group(entrance, body))}</g>`;
}
const poses = (frames, end) => frames.map(([time, art], i) => show(time, frames[i + 1]?.[0] ?? end, art)).join('');
const text = (x, y, label, cls = '', caret = '') =>
  `<text x="${x}" y="${y}" class="${cls}">${label.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}${caret ? `<tspan fill="var(--${caret})" font-weight="700">|</tspan>` : ''}</text>`;
const rect = (x, y, w, h, fill) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="var(--${fill})"/>`;

// Two 2 px cuts per corner. Inset the fill by a pixel for an unbroken hairline.
function box(x, y, w, h, fill, edge) {
  const cut = (a, b, width, height, color) =>
    `<path fill="var(--${color})" d="M${a + 4} ${b}h${width - 8}v2h2v2h2v${height - 8}h-2v2h-2v2h-${width - 8}v-2h-2v-2h-2v-${height - 8}h2v-2h2Z"/>`;
  return edge ? cut(x, y, w, h, edge) + cut(x + 1, y + 1, w - 2, h - 2, fill) : cut(x, y, w, h, fill);
}
const icons = {
  page: 'M0 0h10v2H2v12h10V6h-2V2h2v2h2v12H0zM4 6h4v2H4zM4 10h6v2H4z',
  chat: 'M0 0h16v12H8l-4 4H2v-4H0zM2 2v8h2v2l2-2h8V2z',
  plus: 'M6 0h2v6h6v2H8v6H6V8H0V6h6z',
  dots: 'M0 0h3v3H0zM7 0h3v3H7zM14 0h3v3h-3z',
  check: 'M0 4h2v2h2v2h2V6h2V4h2V2h2V0h2v4h-2v2h-2v2H8v2H6v2H4v-2H2V8H0z',
  close: 'M0 0h2v2H0zM2 2h2v2H2zM4 4h2v2H4zM6 2h2v2H6zM8 0h2v2H8zM2 6h2v2H2zM0 8h2v2H0zM6 6h2v2H6zM8 8h2v2H8z',
  enter: 'M14 0h2v10H4v2H2v-2H0V8h2V6h2v2h10zM4 4h2v2H4zM4 12h2v2H4z',
  bookmark: 'M0 0h12v16H10v-2H8v-2H4v2H2v2H0zM2 2v10h2v-2h4v2h2V2z',
  person: 'M4 0h8v8H4zM2 10h12v2h2v4H0v-4h2z',
  spark: 'M4 0h2v4h4v2H6v4H4V6H0V4h4z',
};
const icon = (name, x, y, color = 'muted') =>
  `<path transform="translate(${x} ${y})" d="${icons[name]}" fill="var(--${color})" fill-rule="evenodd"/>`;

// A small drawing made from runs of equal-colour stitches.
function sprite(x, y, rows, size = 2) {
  const inks = { '#': 'ink', '+': 'muted', r: 'rose', o: 'outline', f: 'fur', e: 'ear', m: 'muzzle', n: 'nose', w: 'paper', g: 'glint' };
  const paths = new Map();
  rows.forEach((row, j) => {
    for (const match of row.matchAll(/([^.])\1*/g)) {
      const [run, color] = match;
      const width = run.length * size;
      const left = match.index;
      paths.set(color, (paths.get(color) ?? '') + `M${left * size} ${j * size}h${width}v${size}h-${width}z`);
    }
  });
  return at(x, y, [...paths].map(([c, d]) => `<path d="${d}" fill="var(--${inks[c]})"/>`).join(''));
}

function navigation() {
  const logo = sprite(20, 20, ['#######++..','#######+++.', '###########', '#++++######', '###....####', '####...####', '####.+.####', '###.+++.###', '##.++r++.##', '....+++....','.....+.....']);
  let art = rect(8, 12, 160, 474, 'rail') + rect(12, 8, 156, 478, 'rail') + rect(12, 486, 156, 4, 'rail') + logo + text(52, 37, 'Barkdown', 'heading');
  art += text(22, 86, 'PAGES', 'mono') + icon('plus', 136, 74);
  art += box(12, 100, 152, 34, 'selected') + rect(12, 108, 2, 18, 'rose');
  ['Q4 Launch Notes', 'Team meeting', 'Copy ideas', 'Reading list'].forEach((page, i) => {
    art += icon('page', 20, 108 + i * 34, i ? 'muted' : 'ink') + text(42, 122 + i * 34, page, i ? 'small' : 'small bold');
  });
  art += rect(22, 254, 130, 1, 'line') + text(22, 286, 'RECENT CHATS', 'mono') + icon('plus', 136, 274);
  ['Launch prep', 'Weekly recap'].forEach((chat, i) => {
    art += icon('chat', 24, 308 + i * 34) + text(48, 321 + i * 34, chat, 'small');
  });
  art += rect(22, 438, 130, 1, 'line') + icon('person', 24, 456) + text(50, 470, 'Personal', 'small bold') + icon('dots', 134, 462);
  return art;
}

function rocket() {
  return sprite(206, 82, [
    '.............#####', '..........########', '.........##wwww###', '........##wwwww###',
    '.......##wwrrww##.', '......##wwrrrrw##.', '.....##wwwrrrrw##.', '..####wwwwwrrw##..',
    '.###wwwwwwwww##...', '##.##wwwwwww##....', '....##wwwww###....', '.....##ww##.##....',
    '..rr..####..##....', '.rrr...##..##.....', '.rr..r..#.##......', 'rr..rr............',
    '...rr.............',
  ]) + icon('spark', 200, 86) + icon('spark', 236, 110, 'rose');
}

const tasks = [
  ['Publish the pricing page', true],
  ['Test signup on mobile', true],
  ['Get Mia’s email approval', false],
  ['Book the team demo', true],
];
const done = tasks.filter(([, checked]) => checked).length;
const count = `${done} of ${tasks.length}`;
function paper() {
  let art = icon('page', 12, 22, 'ink') + text(34, 36, 'Q4 Launch Notes', 'small bold') + icon('close', 158, 26)
    + rect(8, 52, 166, 2, 'ink') + icon('plus', 182, 24) + icon('bookmark', 208, 22) + icon('dots', 232, 30)
    + text(16, 108, 'Q4 Launch Notes', 'title') + rocket()
    + text(16, 134, 'Launch day · 14 November', 'muted') + rect(16, 158, 228, 1, 'line')
    + text(16, 192, 'Checklist', 'heading') + text(244, 191, `${count} done`, 'mono end');
  for (const [i, [task, checked]] of tasks.entries()) {
    const y = 210 + i * 32;
    const start = read + .45 + i * .9;
    const focus = box(8, y - 6, 244, 30, 'focus') + rect(8, y, 2, 18, 'rose');
    art += show(start, start + .9, focus);
    art += checked
      ? rect(16, y, 18, 18, 'green') + icon('check', 18, y + 2, 'paper')
      : rect(16, y, 18, 18, 'input') + rect(18, y + 2, 14, 14, 'paper');
    art += text(46, y + 14, task, checked ? 'checked muted' : 'bold');
  }

  // Keep the finished text with its backdrop through the entire exit.
  const summary = box(16, 350, 228, 110, 'wash') + rect(16, 354, 4, 102, 'green')
    + text(30, 379, 'Summary', 'heading')
    + show(reply, loop, icon('check', 154, 368, 'green') + text(174, 379, 'Updated', 'small bold green'));
  // The agent caret is part of the same text run as the edit, so it follows the actual font metrics.
  const lines = [
    [407, [`${count} done.`, ' Mia still needs']],
    [430, ['to approve', ' the launch email.']],
  ];
  let write = '';
  for (const [i, [y, chunks]] of lines.entries()) {
    const start = insert + .4 + i * .92;
    const end = i === lines.length - 1 ? reply : start + .92;
    const line = chunks.join('');
    write += poses([
      [start, text(30, y, chunks[0], '', 'rose')],
      [start + .42, text(30, y, line, '', 'rose')],
    ], end) + show(end, loop, text(30, y, line));
  }
  const reveal = track([[0, 'clip-path:inset(0 100% 0 0)'], [insert, 'clip-path:inset(0 100% 0 0)', 'steps(114,end)'],
    [insert + .28, 'clip-path:inset(0 0 0 0)'], [reset, 'clip-path:inset(0 0 0 0)', 'steps(114,end)'],
    [reset + .28, 'clip-path:inset(0 100% 0 0)']]);
  return art + group('block ' + reveal, summary + write);
}

// The Labrador rests its paws on the thread divider. Eyes, ears and muzzle move independently
// in whole stitches. It looks right at the note and perks up when the reply arrives.
function lab() {
  const head = sprite(0, 0, [
    '.........ooooooooooo.........',
    '......ooofffffffffffooo......',
    '....oofffffffffffffffffoo....',
    '...offfffffffffffffffffffo...',
    '..offfffffffffffffffffffffo..',
    '..offfffffffffffffffffffffo..',
    '.offfffffffffffffffffffffffo.',
    '.offfffffffffffffffffffffffo.',
    '.offfffffffffffffffffffffffo.',
    '.offfffffffffffffffffffffffo.',
    '..offfffffffffffffffffffffo..',
    '...offfffffffffffffffffffo...',
    '...offfffffffffffffffffffo...',
    '....offfffffffffffffffffo....',
    '.....offfffffffffffffffo.....',
    '......oofffffffffffffoo......',
    '........oofffffffffoo........',
    '..........ooooooooo..........',
  ], 3);
  const ear = sprite(0, 0, ['....ooo','..ooeeo','.oeeeeo','oeeeeo.','oeeeeo.','oeeeeo.','oeeeeo.','oeeeo..','oeeeo..','.ooo...'], 3);
  const paw = sprite(0, 0, ['..oooo..','.offffo.','offffffo','ofeffefo','.oooooo.'], 3);
  const ears = group(track([[0, move(0)], [send, move(-3)], [send + .16, move(0)],
    [reply, move(-3)], [reply + .16, move(0)]]), at(-6, 6, ear) + `<g transform="translate(93 6) scale(-1 1)">${ear}</g>`);
  const muzzle = sprite(24, 27, ['....mmmmm....','..mmnnnnnmm..','.mmmnnnnnmmm.','mmmmmnnnmmmmm','mmmmmmnmmmmmm','.mmmnnnnnmmm.','..nnmmmmmnn..'], 3);
  const eyes = [21, 57].map(x => {
    const open = at(x, 18, sprite(0, 0, ['nnn','gnn','nnn','nnn'], 3));
    const blink = rect(x, 24, 9, 3, 'nose');
    return poses([[0, blink], [1.12, open], [2.8, blink], [2.94, open], [send, blink],
      [send + .12, open], [9.55, blink], [9.7, open], [reply, blink], [reply + .12, open],
      [16.68, blink], [16.8, open], [reset, blink]], loop);
  }).join('');
  const scan = tasks.flatMap((_, i) => [[read + .45 + i * .9, move(3, 3)], [read + .6 + i * .9, move(0, 3)]]);
  const face = group(track([[0, move(0)], [read, move(0, 3)], ...scan, [reply, move(0)]]),
    eyes + muzzle + show(reply + .12, reset, sprite(39, 45, ['rrr','rrr','.r.'], 3)));
  const bob = track([[0, move(6)], [1, move(3)], [1.12, move(0)], [send, move(-3)], [send + .16, move(0)],
    [reply, move(3)], [reply + .12, move(0)], [reset, move(6)]]);
  const sleep = text(92, 17, 'z', 'mono') + text(102, 7, 'Z', 'small muted');
  const asleep = show(0, 1, sleep) + show(reset + .26, loop, sleep);
  return at(152, -54, asleep + group(bob, head + ears + face) + at(-3, 45, paw) + at(66, 45, paw)
    + show(reply, reply + .72, icon('spark', -24, 12, 'rose') + icon('spark', 100, 24, 'rose')));
}

const ask = ['Check the list and add', 'a short summary.'];
function composer() {
  const start = .75;
  const body = box(18, 388, 354, 86, 'paper', 'input') + icon('plus', 32, 444)
    + box(286, 434, 78, 32, 'ink')
    + show(send - .09, send, box(286, 434, 78, 32, 'pressed'))
    + icon('enter', 296, 444, 'paper') + text(320, 455, 'Send', 'small bold inverse');
  const placeholder = text(32, 416, 'Message BarkBot', 'muted');
  const prompt = ask.join(' ');
  const typed = [];
  let time = start;
  for (const [i, c] of [...prompt].entries()) {
    typed.push([time, text(32, 416, prompt.slice(0, i + 1), '', 'ink')]);
    time += c === ' ' ? .14 : .061 + (i % 4) * .01;
  }
  if (time > send - .2) throw Error('Leave time to read the prompt');
  return body + show(0, start, placeholder) + show(send, loop, placeholder) + poses(typed, send);
}

function progress() {
  const labels = [[read, 'Reading the checklist'], [9.45, `${done} done, ${tasks.length - done} open`], [insert, 'Adding the summary'], [12.45, 'Checking the edit']];
  const shimmer = labels.map(([time, label], i) => {
    const words = text(30, 101, label, 'muted');
    return [time, words + `<clipPath id="work${i}">${words}</clipPath><g clip-path="url(#work${i})">
      <rect x="-36" y="82" width="62" height="24" fill="url(#shine)" class="shine"/></g>`];
  });
  return rise(read, 90, 38, poses(shimmer, reply));
}

function transcript() {
  // Coordinates within the list. Each new row scrolls the preceding rows by precisely its height.
  const divider = rect(18, 0, 354, 1, 'edge') + lab();
  const question = box(180, 18, 192, 60, 'user') + ask.map((s, i) => text(194, 42 + i * 22, s)).join('');
  const secondLine = 15.22;
  const chunks = [
    [reply, 86, 'I added'],
    [14.58, 184, 'I added the summary.'],
    [secondLine, 184, 'I added the summary.', 'Only Mia’s'],
    [15.9, 184, 'I added the summary.', 'Only Mia’s approval'],
    [16.54, 212, 'I added the summary.', 'Only Mia’s approval is left.'],
  ];
  const answer = poses(chunks.map(([time, width, first, second]) => [time,
    box(18, 90, width, second ? 60 : 38, 'bot', 'line') + text(32, 114, first) + (second ? text(32, 136, second) : '')]), loop);
  const edited = box(18, 158, 354, 54, 'paper', 'edge') + icon('page', 32, 176, 'green')
    + text(56, 181, 'Q4 Launch Notes', 'small bold') + text(56, 199, '1 edit', 'mono')
    + box(302, 170, 56, 30, 'rail', 'edge') + text(330, 190, 'Undo', 'center small bold');
  const heightChanges = [[send, 78], [read, 116], [reply, 128], [secondLine, 150], [receipt, 212], [reset, 0]];
  let height = 0;
  const points = [[0, move(0)]];
  for (const [time, target] of heightChanges) {
    points.push([time, move(-height), glide], [time + scrollTime, move(-target)]);
    height = target;
  }
  // A fixed lower edge masks the incoming rows until the list has made room for them.
  const rows = divider + rise(send, 18, 78, show(send, loop, question)) + progress() + answer + rise(receipt, 158, 62, show(receipt, loop, edited));
  return text(195, 84, 'Today · 09:41', 'mono center') + `<g clip-path="url(#thread)">${at(0, 372, group(track(points), rows))}</g>`;
}

// Pane-local coordinates keep the 390 px chat and 260 px Paper tab on the app’s 60/40 split.
const scene = [
  box(10, 10, 816, 486, 'edge'), box(6, 6, 816, 486, 'paper', 'edge'),
  navigation(),
  at(169, 0, rect(0, 55, 390, 435, 'rail') + icon('chat', 18, 24, 'ink') + text(44, 37, 'BarkBot', 'heading')
    + icon('dots', 354, 30) + transcript() + composer()),
  at(560, 0, paper()),
  rect(168, 8, 1, 482, 'line'), rect(559, 8, 1, 482, 'line'), rect(8, 54, 812, 1, 'line'),
].join('\n');

function svg(scheme) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="830" height="500" viewBox="0 0 830 500" role="img" aria-labelledby="title desc">
<title id="title">Barkdown · A checklist becomes a launch summary</title>
<desc id="desc">The sidebar on the left lists Pages and recent chats. In the center chat, a writer asks BarkBot to summarize the checklist in Q4 Launch Notes. BarkBot adds the summary to the Paper tab on the right. Three of four tasks are done. Mia still needs to approve the launch email. Undo is available in chat.</desc>
<!-- Generated by scripts/generate-hero.mjs. Geist and Geist Mono © 2024 The Geist Project Authors. SIL OFL 1.1 in docs/images/brand/fonts/Geist-OFL.txt. -->
<style>
@font-face{font-family:Geist;src:url(data:font/woff2;base64,${font('Geist')}) format("woff2");font-weight:100 900}
@font-face{font-family:"Geist Mono";src:url(data:font/woff2;base64,${font('GeistMono')}) format("woff2");font-weight:100 900}
${scheme}
path,rect{shape-rendering:crispEdges}
text{font:400 15px Geist,sans-serif;fill:var(--ink)}
.title{font-size:22px;font-weight:670;letter-spacing:-.6px}
.heading{font-size:16px;font-weight:630}
.mono{font:500 12px "Geist Mono",monospace;fill:var(--muted)}
.small{font-size:14px}.bold{font-weight:550}.muted{fill:var(--muted)}.inverse{fill:var(--paper)}
.end{text-anchor:end}.center{text-anchor:middle}.green{fill:var(--green)}.checked{text-decoration:line-through}
.block{transform-box:fill-box}
.shine{animation:sweep 1.5s ${glide} infinite}
@keyframes sweep{from{transform:translateX(0)}to{transform:translateX(240px)}}
${css.join('\n')}
@media (prefers-reduced-motion: reduce){*{animation:none !important}}
</style>
<defs>
<clipPath id="thread"><rect x="0" y="56" width="390" height="324"/></clipPath>
<linearGradient id="shine"><stop stop-color="var(--ink)" stop-opacity="0"/><stop offset=".5" stop-color="var(--ink)"/><stop offset="1" stop-color="var(--ink)" stop-opacity="0"/></linearGradient>
</defs>
${scene}
</svg>
`;
}

for (const [name, scheme] of [
  ['brand/hero-light', theme(0)],
  ['brand/hero-dark', theme(1)],
  ['hero', theme(0) + `\n@media (prefers-color-scheme: dark){${theme(1)}}`],
]) {
  const relative = `docs/images/${name}.svg`;
  const output = svg(scheme);
  if (process.argv.includes('--check')) {
    if (readFileSync(file(relative), 'utf8') !== output) throw Error(`Stale ${relative}. Run npm run hero.`);
  } else {
    writeFileSync(file(relative), output);
    console.log(relative, Buffer.byteLength(output), 'bytes');
  }
}
