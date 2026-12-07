// A placement uses the sibling list with the moving page removed. The preview never
// changes that list, so cancel cannot leak a partial move into a workspace autosave.
export function bindPageMoves(host, { pages, parentOf, addPage, render }) {
  const tree = host.querySelector('#bw-pages');
  const status = host.querySelector('#bw-page-move-status');
  const sidebar = tree.closest('.bw-sidebar');
  const rows = new Map([...tree.querySelectorAll('[data-open]')].map(row => [row.dataset.open, row]));
  const siblings = (parent, key) => (parent ? pages.children[parent] || [] : pages.roots).filter(id => id !== key);
  const title = key => rows.get(key)?.querySelector('.bw-page-title').textContent || key;
  const describe = ({ parent, index }) => `position ${index + 1} ${parent ? `under ${title(parent)}` : 'at the top level'}`;
  const announce = text => { status.textContent = text; };

  let move = null;
  let dragKey = null;
  let marker = null;
  let scrollFrame = null;

  function mark(placement) {
    if (marker) marker.node.classList.remove(marker.className);
    marker = null;
    if (!placement?.where) return;
    const node = placement.where === 'root' ? tree : rows.get(placement.target);
    if (!node) return;
    const className = 'drop-' + placement.where;
    node.classList.add(className);
    marker = { node, className };
  }

  function beside(key, target, where) {
    const parent = parentOf(target);
    const index = siblings(parent, key).indexOf(target) + (where === 'after' ? 1 : 0);
    return { parent, index, target, where };
  }

  function dropAt(key, hit, y) {
    if (hit === tree) return { parent: null, index: siblings(null, key).length, where: 'root' };
    const row = hit?.closest('.bw-page-line')?.querySelector('[data-open]');
    if (!row || !tree.contains(row)) return null;
    const target = row.dataset.open;
    for (let ancestor = target; ancestor; ancestor = parentOf(ancestor)) if (ancestor === key) return null;
    const rect = row.getBoundingClientRect();
    const fraction = (y - rect.top) / rect.height;
    if (fraction < 0.25) return beside(key, target, 'before');
    if (fraction > 0.75) return beside(key, target, 'after');
    return { parent: target, index: siblings(target, key).length, target, where: 'into' };
  }

  function keyPlacement(key, { parent, index }, direction) {
    if (direction === 'ArrowLeft' && parent) return beside(key, parent, 'after');
    // A collapsed destination can accept the page, while its rows remain hidden until drop.
    if (parent && !pages.expanded[parent]) return null;
    const peers = siblings(parent, key);
    if (direction === 'ArrowUp' && index > 0) return beside(key, peers[index - 1], 'before');
    if (direction === 'ArrowDown' && index < peers.length) return beside(key, peers[index], 'after');
    const previous = peers[index - 1];
    if (direction === 'ArrowRight' && previous) {
      return { parent: previous, index: siblings(previous, key).length, target: previous, where: 'into' };
    }
    return null;
  }

  function pickup(grip, pointerId = null) {
    const key = grip.dataset.move;
    const parent = parentOf(key);
    const index = (parent ? pages.children[parent] : pages.roots).indexOf(key);
    const original = { parent, index };
    move = { key, grip, pointerId, original, placement: pointerId === null ? original : undefined };
    grip.setAttribute('aria-pressed', 'true');
    announce(`Picked up ${title(key)}, ${describe(original)}.`);
  }

  function preview(placement) {
    const previous = move.placement;
    if (previous === placement || (previous && placement && previous.target === placement.target && previous.where === placement.where)) return;
    move.placement = placement;
    mark(placement);
    announce(placement ? `${title(move.key)}, ${describe(placement)}.` : 'No drop location here.');
  }

  function finish(placement) {
    const { key, grip, pointerId, original } = move;
    const name = title(key);
    move = null;
    if (scrollFrame !== null) cancelAnimationFrame(scrollFrame);
    scrollFrame = null;
    grip.setAttribute('aria-pressed', 'false');
    if (pointerId !== null && grip.hasPointerCapture(pointerId)) grip.releasePointerCapture(pointerId);
    mark(null);
    if (!placement) {
      announce(`Move cancelled. ${name} remains at ${describe(original)}.`);
    } else if (placement.parent === original.parent && placement.index === original.index) {
      announce(`${name} remains at ${describe(original)}.`);
    } else {
      addPage(key, placement.parent, placement.index);
      render();
      if (pointerId === null) {
        [...host.querySelectorAll('[data-move]')].find(node => node.dataset.move === key)?.focus();
      }
      announce(`Dropped ${name}, ${describe(placement)}.`);
    }
  }

  function previewTouch({ x, y }) {
    // Pointer capture keeps events on the grip, so hit-test the point over the tree.
    preview(dropAt(move.key, document.elementFromPoint(x, y), y));
  }

  function scrollTouch() {
    scrollFrame = null;
    if (!move?.point || !sidebar?.isConnected) return;
    const { top, bottom, left, right } = sidebar.getBoundingClientRect();
    const { x, y } = move.point;
    if (x < left || x >= right || y < top || y >= bottom) return;
    const direction = y < top + 30 ? -1 : y > bottom - 30 ? 1 : 0;
    if (!direction) return;
    const before = sidebar.scrollTop;
    sidebar.scrollTop += 9 * direction;
    if (before === sidebar.scrollTop) return;
    previewTouch(move.point);
    scrollFrame = requestAnimationFrame(scrollTouch);
  }

  for (const grip of tree.querySelectorAll('[data-move]')) {
    grip.onclick = event => {
      event.preventDefault();
      if (event.pointerType === 'touch' || event.pointerType === 'pen') return;
      if (move?.grip === grip) finish(move.placement);
      else if (!move) pickup(grip);
    };
    grip.onkeydown = event => {
      if (move?.grip !== grip) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        finish(null);
      } else if (move.pointerId === null && !event.altKey && !event.ctrlKey && !event.metaKey && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
        event.preventDefault();
        const placement = keyPlacement(move.key, move.placement, event.key);
        if (!placement) return announce(`No move in that direction. ${title(move.key)}, ${describe(move.placement)}.`);
        preview(placement);
        rows.get(placement.target)?.scrollIntoView({ block: 'nearest' });
      }
    };
    grip.onblur = () => { if (move?.grip === grip && move.pointerId === null) finish(null); };

    grip.onpointerdown = event => {
      if (!event.isPrimary || event.button !== 0 || !['touch', 'pen'].includes(event.pointerType)) return;
      event.preventDefault();
      if (move) finish(null);
      grip.focus({ preventScroll: true });
      grip.setPointerCapture(event.pointerId);
      pickup(grip, event.pointerId);
    };
    const ownsPointer = event => move?.grip === grip && move.pointerId === event.pointerId;
    grip.onpointermove = event => {
      if (!ownsPointer(event)) return;
      move.point = { x: event.clientX, y: event.clientY };
      previewTouch(move.point);
      if (scrollFrame === null) scrollFrame = requestAnimationFrame(scrollTouch);
    };
    grip.onpointerup = event => {
      if (!ownsPointer(event)) return;
      const { clientX, clientY } = event;
      finish(move.point ? dropAt(move.key, document.elementFromPoint(clientX, clientY), clientY) : null);
    };
    grip.onpointercancel = grip.onlostpointercapture = event => { if (ownsPointer(event)) finish(null); };
    grip.oncontextmenu = event => event.preventDefault();
  }

  // The existing mouse drag works for both Pages and the archives.
  for (const node of host.querySelectorAll('.bw-page[draggable]')) {
    node.addEventListener('dragstart', event => {
      event.stopPropagation();
      if (move?.pointerId != null) { event.preventDefault(); return; }
      if (move) finish(null);
      dragKey = node.dataset.page;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', dragKey);
    });
    node.addEventListener('dragend', () => { dragKey = null; mark(null); });
  }
  tree.addEventListener('dragover', event => {
    if (!dragKey) return;
    const placement = dropAt(dragKey, event.target, event.clientY);
    mark(placement);
    if (!placement) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
  });
  tree.addEventListener('dragleave', event => { if (!tree.contains(event.relatedTarget)) mark(null); });
  tree.addEventListener('drop', event => {
    const key = dragKey || event.dataTransfer.getData('text/plain');
    const placement = key && dropAt(key, event.target, event.clientY);
    mark(null);
    if (!placement) return;
    event.preventDefault();
    addPage(key, placement.parent, placement.index);
    render();
  });
}
