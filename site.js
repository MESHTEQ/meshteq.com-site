/* meshteq.com: the phone menu and the industry zoom. The words are all in the HTML. */
(function () {
  'use strict';

  /* Menu: opening and closing is done by the browser (popover). Here: close it after a choice. */
  const menu = document.getElementById('menu');
  if (menu && menu.hidePopover) {
    const close = () => { if (menu.matches(':popover-open')) menu.hidePopover(); };
    menu.addEventListener('click', e => { if (e.target.closest('a')) close(); });
    window.matchMedia('(min-width: 1000px)').addEventListener('change', m => { if (m.matches) close(); });
  }

  /* Industries: choosing one moves the view of the drawing to that place. */
  const list = document.getElementById('inds');
  const view = document.getElementById('view');
  if (!list || !view) return;

  const items = Array.from(list.children);
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  let box = view.getAttribute('viewBox').split(' ').map(Number);
  let frame;

  const buttons = items.map(item => {
    const title = item.querySelector('h3');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = title.textContent;
    title.textContent = '';
    title.append(button);
    return button;
  });

  function mark(chosen) {
    items.forEach((item, i) => {
      item.classList.toggle('on', item === chosen);
      buttons[i].setAttribute('aria-pressed', String(item === chosen));
    });
  }

  function zoom(to) {
    const from = box.slice();
    const start = performance.now();
    cancelAnimationFrame(frame);
    const step = now => {
      const k = calm.matches ? 1 : Math.max(0, Math.min(1, (now - start) / 650));
      const ease = 1 - Math.pow(1 - k, 3);
      box = from.map((n, i) => n + (to[i] - n) * ease);
      view.setAttribute('viewBox', box.join(' '));
      if (k < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  }

  list.addEventListener('click', e => {
    const item = e.target.closest('li');
    if (!item) return;
    mark(item);
    zoom(item.dataset.view.split(' ').map(Number));
  });

  mark(items[0]);
  list.classList.add('is-live');
})();
