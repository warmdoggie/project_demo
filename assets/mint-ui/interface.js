(function () {
  if (document.documentElement.dataset.ui !== 'mint') return;
  const $ = selector => document.querySelector(selector);
  const button = (text, className, action) => {
    const node = document.createElement('button');
    node.type = 'button'; node.textContent = text; node.className = className;
    node.addEventListener('click', action);
    return node;
  };

  const dock = $('.app-dock');
  const drawer = button('›', '', () => setDrawer(!document.body.classList.contains('prototype-drawer-open')));
  drawer.id = 'prototypeDrawerHandle';
  drawer.setAttribute('aria-label', '展开模块导航');
  dock.id = 'mintModuleNavigation';
  drawer.setAttribute('aria-controls', dock.id);
  document.body.append(drawer);
  function setDrawer(open) {
    document.body.classList.toggle('prototype-drawer-open', open);
    drawer.setAttribute('aria-expanded', String(open));
    drawer.setAttribute('aria-label', open ? '收起模块导航' : '展开模块导航');
    drawer.textContent = open ? '‹' : '›';
  }
  drawer.addEventListener('pointerenter', event => { if (event.pointerType === 'mouse') setDrawer(true); });
  document.addEventListener('pointermove', event => {
    if (event.pointerType === 'mouse' && event.clientX > 260 && !dock.contains(document.activeElement)) setDrawer(false);
  });
  dock.addEventListener('click', event => { if (event.target.closest('[data-view]')) setDrawer(false); });
  document.addEventListener('focusin', event => {
    if (!dock.contains(event.target) && event.target !== drawer) setDrawer(false);
  });
  setDrawer(false);

  const brand = document.createElement('div');
  brand.className = 'prototype-brand';
  brand.innerHTML = '<span class="frame-mark" aria-hidden="true"></span><strong>FRAME</strong>';
  dock.prepend(brand);
  $('.home-hero-hint').textContent = '选择一种制作方式，开始你的下一张作品。';
  for (const [method, kind, files] of [
    ['suite', 'product', ['lip-product.png']],
    ['suiteStudio', 'template', ['t230.webp', 't229.webp', 't228.webp']]
  ]) {
    const art = document.createElement('span');
    art.className = `entry-art ${kind}-art`;
    art.setAttribute('aria-hidden', 'true');
    files.forEach(file => {
      const img = document.createElement('img'); img.src = `/assets/mint-ui/media/${file}`; img.alt = '';
      art.append(img);
    });
    $(`[data-method="${method}"]`).append(art);
  }
  const thread = $('#singleConversationThread');
  const empty = document.createElement('div');
  empty.className = 'prototype-conversation-empty';
  empty.innerHTML = '<span aria-hidden="true"></span><h2>对话式单图</h2><p>按 P1、P2…添加图片，用连续提示词逐轮生成和修改。</p>';
  thread.before(empty);
  const status = $('#singleConversationStatus');
  const submit = $('#singleConversationSubmit');
  function syncConversation() {
    status.classList.toggle('mint-idle-hint', status.textContent.includes('Shift + Enter'));
    submit.setAttribute('aria-label', submit.textContent.trim());
    submit.title = submit.textContent.trim();
    syncSelects.forEach(sync => sync());
  }
  new MutationObserver(syncConversation).observe(status, { childList: true, characterData: true, subtree: true });
  new MutationObserver(syncConversation).observe(submit, { childList: true, characterData: true, subtree: true });

  // Presentation mirrors the live selects; their existing change handlers own all model values.
  const syncSelects = [];
  let closePicker = () => {};
  document.querySelectorAll('.single-conversation-option select').forEach(select => {
    const trigger = button('', 'prototype-select-trigger', () => menu.hidden ? open() : close());
    trigger.setAttribute('role', 'combobox');
    trigger.setAttribute('aria-label', select.getAttribute('aria-label'));
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    const menu = document.createElement('div');
    menu.id = `${select.id}MintMenu`; menu.className = 'prototype-select-menu'; menu.hidden = true;
    menu.setAttribute('role', 'listbox'); menu.setAttribute('aria-label', select.getAttribute('aria-label'));
    trigger.setAttribute('aria-controls', menu.id);
    select.hidden = true; select.after(trigger); document.body.append(menu);
    let highlighted = -1;
    const label = option => select.id === 'singleConversationCount' ? option.value : option.textContent;
    const sync = () => {
      const text = select.selectedOptions.length ? label(select.selectedOptions[0]) : '加载中';
      if (trigger.textContent !== text) trigger.textContent = text;
      trigger.disabled = select.disabled || !select.options.length;
      if (trigger.disabled) close();
    };
    function close() {
      menu.hidden = true; trigger.setAttribute('aria-expanded', 'false'); trigger.removeAttribute('aria-activedescendant');
    }
    function highlight(index) {
      highlighted = index;
      [...menu.children].forEach((item, i) => item.classList.toggle('is-highlighted', index === i));
      const active = menu.children[index];
      if (active) { trigger.setAttribute('aria-activedescendant', active.id); active.scrollIntoView({ block: 'nearest' }); }
    }
    function choose(index) {
      if (!select.options[index] || select.options[index].disabled || select.disabled) return;
      select.selectedIndex = index;
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
      sync(); close(); trigger.focus();
    }
    function open() {
      closePicker(); sync(); if (trigger.disabled) return;
      menu.replaceChildren(...[...select.options].map((option, index) => {
        const item = document.createElement('div'); item.id = `${menu.id}-${index}`;
        item.setAttribute('role', 'option'); item.setAttribute('aria-selected', String(option.selected));
        item.setAttribute('aria-disabled', String(option.disabled)); item.textContent = label(option);
        item.addEventListener('click', () => choose(index));
        return item;
      }));
      menu.hidden = false;
      const box = trigger.closest('label').getBoundingClientRect();
      const width = Math.min(Math.max(200, box.width), innerWidth - 24);
      const below = innerHeight - box.bottom - 12;
      const above = box.top - 12;
      menu.style.width = `${width}px`;
      menu.style.left = `${Math.max(12, Math.min(box.left, innerWidth - width - 12))}px`;
      menu.style.maxHeight = `${Math.max(40, Math.min(280, Math.max(below, above)))}px`;
      const height = menu.getBoundingClientRect().height;
      menu.style.top = `${below >= height ? box.bottom + 6 : Math.max(12, box.top - height - 6)}px`;
      trigger.setAttribute('aria-expanded', 'true'); closePicker = close; highlight(select.selectedIndex);
    }
    trigger.addEventListener('keydown', event => {
      if (event.key === 'Escape') { close(); return; }
      if (event.key === 'Tab') { close(); return; }
      if (event.key === 'Enter' && !menu.hidden) { event.preventDefault(); choose(highlighted); return; }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault(); if (menu.hidden) open();
      const enabled = [...select.options].map((option, i) => option.disabled ? -1 : i).filter(i => i >= 0);
      const direction = event.key === 'ArrowUp' ? -1 : 1;
      const next = event.key === 'Home' ? enabled[0] : event.key === 'End' ? enabled.at(-1)
        : enabled[Math.max(0, Math.min(enabled.length - 1, enabled.indexOf(highlighted) + direction))];
      if (next !== undefined) highlight(next);
    });
    select.addEventListener('change', sync);
    new MutationObserver(sync).observe(select, { attributes: true, childList: true, subtree: true });
    syncSelects.push(sync); sync();
  });
  document.addEventListener('pointerdown', event => {
    if (!event.target.closest('.prototype-select-trigger,.prototype-select-menu')) closePicker();
  });
  document.addEventListener('scroll', event => { if (!event.target.closest?.('.prototype-select-menu')) closePicker(); }, true);
  window.addEventListener('resize', () => closePicker());
  syncConversation();

  const bar = document.createElement('div'); bar.className = 'mint-task-bar'; bar.hidden = true;
  $('.topbar').after(bar);
  const conversationBack = $('.single-conversation-page-head [data-back]');
  conversationBack.classList.add('mint-conversation-back');
  conversationBack.textContent = '←';
  conversationBack.title = '返回主页';
  conversationBack.setAttribute('aria-label', '返回主页');
  $('#pageTitle').parentElement.prepend(conversationBack);
  const visibility = button('隐藏任务栏', 'mint-task-visibility', () => { tasksHidden = !tasksHidden; setPanel(false); signature = ''; syncTasks(); });
  visibility.hidden = true; $('.topbar-actions').prepend(visibility);
  let tasksHidden = false, panelOpen = false, position = null, signature = '', toggle = null;
  const workflows = { promptOptimization: 'suite', singleConversation: 'single_conversation', skuImage: 'sku_image' };
  function source() {
    const workflow = workflows[document.body.dataset.view];
    if (workflow) return $(`[data-generation-task-group="${workflow}"]`);
    return document.body.dataset.view === 'suiteStudio' ? $('.suite-studio-task-rail') : null;
  }
  function rail() { const group = source(); return group?.closest('#generationTaskSidebar') || group; }
  function positionPanel(node) {
    if (!node) return;
    const box = node.getBoundingClientRect();
    const wanted = position || { x: innerWidth - box.width - 24, y: bar.getBoundingClientRect().bottom + 12 };
    const x = Math.max(12, Math.min(wanted.x, innerWidth - box.width - 12));
    const y = Math.max(12, Math.min(wanted.y, innerHeight - box.height - 12));
    node.style.left = `${x}px`; node.style.top = `${y}px`;
  }
  function setPanel(open) {
    panelOpen = open; document.body.classList.toggle('mint-task-open', open);
    toggle?.setAttribute('aria-expanded', String(open));
    if (open) positionPanel(rail());
  }
  function addPanelHeader(node) {
    if (node.querySelector('.mint-task-window-header')) return;
    const header = document.createElement('div'); header.className = 'mint-task-window-header';
    const handle = button('⠿  全部任务', 'mint-task-drag', () => {});
    handle.setAttribute('aria-label', '移动任务浮窗');
    handle.title = '拖动移动；也可以使用方向键';
    let drag;
    handle.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      const box = node.getBoundingClientRect();
      drag = { x: event.clientX, y: event.clientY, left: box.left, top: box.top };
      handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener('pointermove', event => {
      if (!drag) return;
      position = { x: drag.left + event.clientX - drag.x, y: drag.top + event.clientY - drag.y }; positionPanel(node);
    });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(name => handle.addEventListener(name, () => { drag = null; }));
    handle.addEventListener('keydown', event => {
      const delta = { ArrowLeft: [-20, 0], ArrowRight: [20, 0], ArrowUp: [0, -20], ArrowDown: [0, 20] }[event.key];
      if (!delta) return;
      event.preventDefault(); const box = node.getBoundingClientRect();
      position = { x: box.left + delta[0], y: box.top + delta[1] }; positionPanel(node);
    });
    const close = button('×', 'mint-task-close', () => { setPanel(false); toggle?.focus(); });
    close.setAttribute('aria-label', '关闭任务浮窗');
    header.append(handle, close); node.prepend(header);
  }
  function syncTasks() {
    const group = source();
    if (document.body.dataset.view === 'singleConversation') {
      if (bar.parentElement !== $('.topbar')) $('.topbar-actions').before(bar);
    } else if (bar.parentElement === $('.topbar')) $('.topbar').after(bar);
    visibility.hidden = !group; bar.hidden = !group || tasksHidden;
    visibility.textContent = tasksHidden ? '显示任务栏' : '隐藏任务栏';
    visibility.title = visibility.textContent;
    visibility.setAttribute('aria-label', visibility.textContent);
    visibility.setAttribute('aria-pressed', String(tasksHidden));
    document.body.classList.toggle('mint-has-tasks', Boolean(group));
    document.querySelectorAll('[data-generation-task-group]').forEach(node => node.classList.toggle('mint-active-group', node === group));
    if (!group) { setPanel(false); signature = ''; return; }
    const panel = group.querySelector('.generation-task-group-panel');
    if (panel?.hidden) { group.querySelector('[data-task-workflow]').click(); return; }
    const expand = group.querySelector('[data-task-group-all],[data-suite-task-toggle]');
    if (expand && !expand.hidden && (expand.hasAttribute('data-suite-task-toggle') ? expand.getAttribute('aria-expanded') === 'false' : !group.classList.contains('show-all'))) {
      expand.click(); return;
    }
    const entries = [...group.querySelectorAll('[data-open-workspace],[data-suite-task]')];
    const addSource = group.querySelector('[data-task-group-new],[data-suite-new-task]');
    addPanelHeader(rail());
    const key = entry => entry.dataset.suiteTask || `${entry.closest('article')?.dataset.workspaceSource}:${entry.closest('article')?.dataset.workspaceId}`;
    const next = document.body.dataset.view + entries.map(entry => `${key(entry)}:${entry.textContent}:${entry.getAttribute('aria-current')}:${entry.getAttribute('aria-busy')}`).join('|') + addSource?.disabled;
    if (signature !== next) {
      signature = next;
      const tabs = document.createElement('div'); tabs.className = 'mint-task-tabs';
      const recent = entries.slice(0, 3), active = entries.find(entry => entry.getAttribute('aria-current') === 'true');
      if (active && !recent.includes(active)) recent[recent.length - 1] = active;
      recent.forEach(entry => {
        const identity = key(entry);
        const tab = button(entry.querySelector('strong')?.textContent || entry.textContent, 'mint-task-tab', () => {
          const current = [...(source()?.querySelectorAll('[data-open-workspace],[data-suite-task]') || [])];
          current.find(item => key(item) === identity)?.click();
        });
        tab.title = entry.textContent; tab.setAttribute('aria-current', String(entry === active));
        if (entry.getAttribute('aria-busy')) tab.setAttribute('aria-busy', entry.getAttribute('aria-busy'));
        tabs.append(tab);
      });
      const add = button('＋ 新建', 'mint-task-add', () => { source()?.querySelector('[data-task-group-new],[data-suite-new-task]')?.click(); setPanel(false); });
      add.title = '新建任务';
      add.setAttribute('aria-label', '新建任务');
      add.disabled = !addSource || addSource.disabled;
      toggle = button(`全部任务 · ${entries.length}`, 'mint-task-toggle', () => setPanel(!panelOpen));
      toggle.setAttribute('aria-expanded', String(panelOpen));
      bar.replaceChildren(tabs, add, toggle);
    }
    if (panelOpen) positionPanel(rail());
    syncSelects.forEach(sync => sync());
  }
  let queued = false;
  const scheduleTasks = () => {
    if (queued) return; queued = true;
    requestAnimationFrame(() => { queued = false; syncTasks(); });
  };
  new MutationObserver(scheduleTasks).observe($('#generationTaskSidebar'), { childList: true, subtree: true });
  new MutationObserver(scheduleTasks).observe($('#suiteStudioView'), { childList: true, subtree: true });
  let lastView = document.body.dataset.view;
  new MutationObserver(() => {
    if (lastView !== document.body.dataset.view) { setPanel(false); lastView = document.body.dataset.view; signature = ''; }
    scheduleTasks();
  }).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    if (panelOpen) { setPanel(false); toggle?.focus(); }
    if (document.body.classList.contains('prototype-drawer-open')) { setDrawer(false); drawer.focus(); }
  });
  window.addEventListener('resize', () => { if (panelOpen) positionPanel(rail()); });
  syncTasks();
})();
