import { useLayoutEffect, useRef } from 'react';

// 鼠标：按下后一移动超过 DRAG_THRESHOLD 就立刻开始拖，不需要先按住不动（桌面通用手感）；
// 不动就松开仍是普通点击，按多久都不会被当成拖动吞掉。
// 触屏 / 笔：移动本身是滚动，所以仍需短按住 TOUCH_HOLD_MS 才拿起，期间允许 MOVE_TOLERANCE 的抖动。
const DRAG_THRESHOLD = 5;
const TOUCH_HOLD_MS = 260;
const MOVE_TOLERANCE = 7;
const EDGE_SIZE = 44;
const HANDLE = '[data-sidebar-sort-handle]';
const ITEM = '[data-sidebar-sort-id]';
const GROUP = '[data-sidebar-sort-group]';
const CONTROL = 'button, [role="button"], a, input, select, textarea, [contenteditable="true"]';

function sortTarget(target) {
  const handle = target.closest?.(HANDLE);
  const control = target.closest?.(CONTROL);
  if (!handle || (control && handle.contains(control))) return null;
  const item = handle.closest(ITEM);
  const group = item?.parentElement;
  if (!group?.matches(GROUP)) return null;
  return { handle, item, group, items: Array.from(group.children) };
}

function sameItems(gesture) {
  const children = gesture.group.children;
  return gesture.group.isConnected && children.length === gesture.items.length
    && gesture.items.every((item, index) => children[index] === item);
}

function sameLayout(gesture, root) {
  if (!sameItems(gesture)) return false;
  if (!gesture.rows) return true;
  // The group can move when an earlier project loads, even if its own rows did not change.
  const top = gesture.group.getBoundingClientRect().top + root.scrollTop - root.getBoundingClientRect().top;
  return Math.abs(top - gesture.groupTop) <= 1
    && gesture.rows.every((row, index) => Math.abs(row.height - gesture.items[index].offsetHeight) <= 1);
}

function animateRows(positions) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const offsets = positions
    .filter(([item]) => item.isConnected)
    .map(([item, oldTop]) => [item, oldTop - item.getBoundingClientRect().top]);
  for (const [item, offset] of offsets) {
    if (Math.abs(offset) < 1) continue;
    item.animate(
      [{ transform: `translateY(${offset}px)` }, { transform: 'translateY(0)' }],
      { duration: 180, easing: 'cubic-bezier(.2,.8,.2,1)' }
    );
  }
}

function isWithin(gesture, bounds, scrollTop) {
  const { x, y, group } = gesture;
  if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return false;
  if (group.dataset.sidebarSortGroup === 'projects') return true;
  const contentY = y - bounds.top + scrollTop;
  return contentY >= gesture.rows[0].top && contentY <= gesture.rows.at(-1).bottom;
}

function insertionIndex(gesture, contentY) {
  const { rows, from, pressOffset, handleHeight } = gesture;
  const center = contentY - pressOffset + handleHeight / 2;
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (center >= rows[middle].center) low = middle + 1;
    else high = middle;
  }
  // The held row has no crossing threshold of its own.
  return low > from ? low - 1 : low;
}

export function useSidebarSort(disabled, onMove) {
  const scrollRef = useRef(null);
  const options = useRef({ disabled, onMove });
  const reconcile = useRef(null);
  const landing = useRef(null);
  useLayoutEffect(() => {
    options.current = { disabled, onMove };
    reconcile.current?.();
    if (landing.current) {
      const { positions, focus, scroll } = landing.current;
      landing.current = null;
      animateRows(positions);
      if (focus?.isConnected) {
        focus.focus({ preventScroll: true });
        if (scroll) focus.scrollIntoView({ block: 'nearest' });
      }
    }
  });

  useLayoutEffect(() => {
    const root = scrollRef.current;
    let gesture = null;
    let blockedClick = false;
    let clickTimer;

    const allowClick = () => {
      clearTimeout(clickTimer);
      blockedClick = false;
    };
    const allowNextClick = () => {
      clearTimeout(clickTimer);
      clickTimer = setTimeout(allowClick, 0);
    };
    const blockDragClick = (event) => {
      if (!blockedClick || event.detail === 0) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      allowClick();
    };
    const preventTouchScroll = (event) => {
      if (gesture?.ghost && event.cancelable) event.preventDefault();
    };

    function finish(commit = false, animate = true) {
      const current = gesture;
      if (!current) return;
      gesture = null;
      clearTimeout(current.timer);
      cancelAnimationFrame(current.frame);
      window.removeEventListener('touchmove', preventTouchScroll, true);
      if (!current.ghost) return;

      const positions = animate ? current.items.map((item) => item === current.item
        ? [current.handle, current.ghost.getBoundingClientRect().top]
        : [item, item.getBoundingClientRect().top]) : [];
      const focus = document.activeElement === current.handle ? current.handle : null;
      const moved = commit && current.from !== current.to && options.current.onMove(
        current.group.dataset.sidebarSortGroup, current.group.dataset.sidebarProjectId,
        current.item.dataset.sidebarSortId, current.items[current.to].dataset.sidebarSortId
      );
      current.layer.remove();
      delete root.dataset.sidebarSorting;
      delete current.group.dataset.sidebarSortActive;
      delete current.item.dataset.sidebarSortSource;
      for (const item of current.items) item.style.removeProperty('--fc-sidebar-sort-shift');
      if (current.handle.hasPointerCapture(current.pointerId)) current.handle.releasePointerCapture(current.pointerId);
      if (moved) landing.current = { positions, focus };
      else if (animate) animateRows(positions);
    }

    function paint(time, scrollAtEdge) {
      const current = gesture;
      if (!current?.ghost) return;
      current.frame = 0;
      const bounds = root.getBoundingClientRect();
      const edge = Math.min(EDGE_SIZE, bounds.height / 3);
      let speed = 0;
      if (scrollAtEdge && edge > 0 && current.x >= bounds.left && current.x <= bounds.right
        && current.y >= bounds.top && current.y <= bounds.bottom) {
        if (current.y < bounds.top + edge) speed = (current.y - bounds.top - edge) / edge;
        if (current.y > bounds.bottom - edge) speed = (current.y - bounds.bottom + edge) / edge;
      }
      const previousScroll = root.scrollTop;
      if (speed) {
        const elapsed = current.lastFrame ? Math.min(time - current.lastFrame, 32) : 16;
        root.scrollTop += Math.sign(speed) * Math.max(1, Math.round(1.15 * speed ** 2 * elapsed));
      }
      current.lastFrame = time;
      const scrollTop = root.scrollTop;
      const valid = isWithin(current, bounds, scrollTop);
      const to = valid ? insertionIndex(current, current.y - bounds.top + scrollTop) : current.from;
      if (to !== current.to) {
        for (let index = Math.min(current.from, current.to, to); index <= Math.max(current.from, current.to, to); index++) {
          let shift = 0;
          if (current.from < index && index <= to) shift = -current.extent;
          if (to <= index && index < current.from) shift = current.extent;
          current.items[index].style.setProperty('--fc-sidebar-sort-shift', `${shift}px`);
        }
        current.to = to;
      }
      const slot = to <= current.from ? current.rows[to].top : current.rows[to].bottom - current.rows[current.from].height;
      current.marker.hidden = !valid;
      current.marker.style.transform = `translateY(${slot + bounds.top - scrollTop}px)`;
      current.ghost.style.transform = `translateY(${current.y - current.pressOffset}px)`;
      current.ghost.classList.toggle('fc-sidebar-sort-outside', !valid);
      if (speed && previousScroll !== scrollTop) requestPaint();
    }

    function requestPaint() {
      if (!gesture.frame) gesture.frame = requestAnimationFrame((time) => paint(time, true));
    }

    function lift() {
      const current = gesture;
      if (!current || options.current.disabled || !sameItems(current)) return finish(false, false);
      try {
        current.handle.setPointerCapture(current.pointerId);
      } catch {
        return finish(false, false);
      }
      if (!current.handle.hasPointerCapture(current.pointerId)) return finish(false, false);

      const bounds = root.getBoundingClientRect();
      const handleBounds = current.handle.getBoundingClientRect();
      const contentOffset = root.scrollTop - bounds.top;
      current.groupTop = current.group.getBoundingClientRect().top + contentOffset;
      const rows = current.items.map((item) => {
        const bounds = item.getBoundingClientRect();
        const header = item === current.item ? handleBounds
          : (item.matches(HANDLE) ? item : item.querySelector(HANDLE)).getBoundingClientRect();
        return {
          top: bounds.top + contentOffset,
          bottom: bounds.bottom + contentOffset,
          height: bounds.height,
          center: header.top + header.height / 2 + contentOffset
        };
      });
      current.rows = rows;
      current.from = current.items.indexOf(current.item);
      current.to = current.from;
      const row = rows[current.from];
      const gap = rows[current.from + 1] ? rows[current.from + 1].top - row.bottom
        : row.top - rows[current.from - 1].bottom;
      current.extent = row.height + gap;
      // 以按下点为锚：鼠标是移动后才拿起的，这时 y 已经离开按下点几像素了
      current.pressOffset = current.startY - handleBounds.top;
      window.getSelection?.()?.removeAllRanges();
      current.handleHeight = handleBounds.height;
      current.layer = document.createElement('div');
      current.layer.className = 'fc-sidebar-sort-layer';
      current.layer.setAttribute('aria-hidden', 'true');
      current.layer.inert = true;
      current.layer.style.clipPath = `inset(${bounds.top}px ${window.innerWidth - bounds.right}px ${window.innerHeight - bounds.bottom}px ${bounds.left}px)`;
      current.marker = document.createElement('div');
      current.marker.className = 'fc-sidebar-sort-marker';
      current.ghost = current.handle.cloneNode(true);
      current.ghost.classList.add('fc-sidebar-sort-ghost');
      current.ghost.removeAttribute('title');
      for (const node of [current.marker, current.ghost]) {
        node.style.left = `${handleBounds.left}px`;
        node.style.width = `${handleBounds.width}px`;
      }
      current.layer.append(current.marker, current.ghost);
      document.body.append(current.layer);
      root.dataset.sidebarSorting = '';
      current.group.dataset.sidebarSortActive = '';
      current.item.dataset.sidebarSortSource = '';
      blockedClick = true;
      paint(performance.now(), true);
    }

    function start(event) {
      if (!gesture) allowClick();
      if (gesture || options.current.disabled || !event.isPrimary || event.button !== 0 || event.ctrlKey) return;
      const target = sortTarget(event.target);
      if (!target || target.items.length < 2) return;
      const mouse = event.pointerType === 'mouse';
      gesture = {
        ...target, pointerId: event.pointerId, pointerType: event.pointerType, x: event.clientX, y: event.clientY,
        startX: event.clientX, startY: event.clientY, timer: mouse ? 0 : setTimeout(lift, TOUCH_HOLD_MS)
      };
      if (event.pointerType === 'touch') window.addEventListener('touchmove', preventTouchScroll, { capture: true, passive: false });
    }

    function move(event) {
      const current = gesture;
      if (!current || event.pointerId !== current.pointerId) return;
      if (event.pointerType === 'mouse' && !(event.buttons & 1)) return finish();
      current.x = event.clientX;
      current.y = event.clientY;
      if (!current.ghost) {
        const distance = Math.hypot(current.x - current.startX, current.y - current.startY);
        if (current.pointerType === 'mouse') {
          if (distance > DRAG_THRESHOLD) lift();
        } else if (distance > MOVE_TOLERANCE) finish();
        return;
      }
      requestPaint();
    }

    function release(event) {
      const current = gesture;
      if (current && event.pointerId === current.pointerId) {
        if (current.ghost && sameLayout(current, root)) {
          cancelAnimationFrame(current.frame);
          current.x = event.clientX;
          current.y = event.clientY;
          paint(performance.now(), false);
          finish(isWithin(current, root.getBoundingClientRect(), root.scrollTop));
        } else finish(false, false);
      }
      if (blockedClick) allowNextClick();
    }

    function cancelPointer(event) {
      if (event.pointerId === gesture?.pointerId) finish();
      if (blockedClick) allowNextClick();
    }

    function loseCapture(event) {
      if (event.pointerId === gesture?.pointerId && event.target === gesture.handle) finish();
    }

    function keydown(event) {
      if (event.key === 'Escape' && gesture) {
        if (gesture.ghost) {
          event.preventDefault();
          event.stopPropagation();
        }
        finish();
        return;
      }
      if (options.current.disabled || gesture || !event.altKey || event.ctrlKey || event.metaKey
        || !['ArrowUp', 'ArrowDown'].includes(event.key) || !root.contains(event.target)) return;
      const target = sortTarget(event.target);
      if (!target || target.handle !== event.target) return;
      const index = target.items.indexOf(target.item);
      const neighbor = target.items[index + (event.key === 'ArrowUp' ? -1 : 1)];
      event.preventDefault();
      if (!neighbor) return;
      const positions = [target.item, neighbor].map((item) => [item, item.getBoundingClientRect().top]);
      if (options.current.onMove(target.group.dataset.sidebarSortGroup, target.group.dataset.sidebarProjectId,
        target.item.dataset.sidebarSortId, neighbor.dataset.sidebarSortId)) {
        landing.current = { positions, focus: target.handle, scroll: true };
      }
    }

    const cancel = () => finish();
    const wheel = () => { if (gesture?.ghost) requestPaint(); else finish(); };
    const contextMenu = (event) => {
      if (!gesture?.ghost || gesture.pointerType === 'mouse') return;
      event.preventDefault();
      event.stopPropagation();
    };
    const nativeDrag = (event) => { if (gesture) event.preventDefault(); };
    const clearBlocked = () => { if (!gesture) allowClick(); };
    const listeners = [
      [root, 'pointerdown', start], [root, 'contextmenu', contextMenu, true], [root, 'dragstart', nativeDrag],
      [root, 'lostpointercapture', loseCapture], [root, 'scroll', wheel, { passive: true }],
      [window, 'pointerdown', clearBlocked, true], [window, 'pointermove', move, true],
      [window, 'pointerup', release, true], [window, 'pointercancel', cancelPointer, true],
      [window, 'click', blockDragClick, true], [window, 'keydown', keydown, true],
      [window, 'blur', cancel], [window, 'resize', cancel]
    ];
    for (const [target, event, listener, config] of listeners) target.addEventListener(event, listener, config);
    reconcile.current = () => {
      if (gesture && (options.current.disabled || !sameLayout(gesture, root))) {
        finish(false, false);
      }
    };
    return () => {
      finish(false, false);
      allowClick();
      reconcile.current = null;
      landing.current = null;
      for (const [target, event, listener, config] of listeners) target.removeEventListener(event, listener, config);
    };
  }, []);

  return scrollRef;
}
