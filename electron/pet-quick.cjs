'use strict';
const { ipcRenderer } = require('electron');
window.addEventListener('DOMContentLoaded', () => {
  const $ = id => document.getElementById(id);
  const send = (action, value) => ipcRenderer.send('quick:action', action, value);
  const clock = n => [Math.floor(n / 60), n % 60].map(x => String(x).padStart(2, '0')).join(':');
  const pressed = (el, flag) => el.setAttribute('aria-pressed', flag);
  const element = (tag, parent, text) => {
    const child = document.createElement(tag);
    child.textContent = text || '';
    parent.append(child);
    return child;
  };
  $('dismiss').onclick = () => window.close();
  document.onkeydown = e => { if (e.key === 'Escape') window.close(); };
  if (process.argv.includes('--pet-panel-drag')) {
    document.body.classList.add('manual-drag');
    const bar = document.querySelector('header');
    const end = () => ipcRenderer.send('panel:drag', 'end');
    bar.onpointerdown = e => {
      if (e.button || e.target.closest('button')) return;
      bar.setPointerCapture(e.pointerId);
      ipcRenderer.send('panel:drag', 'start', e.clientX, e.clientY);
    };
    bar.onpointermove = e => {
      if (bar.hasPointerCapture(e.pointerId)) ipcRenderer.send('panel:drag', 'move', e.clientX, e.clientY);
    };
    bar.onlostpointercapture = end;
    window.addEventListener('blur', end);
  }
  for (const action of ['start', 'stop', 'enable', 'lock', 'settings']) $(action).onclick = () => send(action);
  $('attention').onchange = () => send('attention', $('attention').checked);
  $('half').onclick = () => send('full', false);
  $('full').onclick = () => send('full', true);
  function choices(id, items, value, action) {
    const node = $(id);
    const signature = JSON.stringify(items);
    if (node.dataset.items !== signature) {
      node.dataset.items = signature;
      node.replaceChildren();
      for (const [key, label] of items) element('button', node, label).onclick = () => send(action, key);
    }
    items.forEach(([key], i) => pressed(node.children[i], key === value));
  }
  const rows = new Map();
  function taskRow(task) {
    if (!rows.has(task.source)) {
      const row = element('div', $('tasks'));
      row.className = 'task';
      const info = element('div', row);
      element('b', info, task.name);
      rows.set(task.source, {
        status: element('span', info), recent: element('small', info), action: element('button', row),
      });
    }
    const { status, recent, action } = rows.get(task.source);
    const r = task.recent;
    status.textContent = task.status + (task.count > 1 ? ' · ' + task.count + ' 项' : '');
    const at = r && new Date(r.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    recent.classList.toggle('unread', !!r?.unread);
    recent.textContent = r ? [at, r.label, r.summary].filter(Boolean).join('  ') : '';
    recent.title = recent.textContent;
    recent.hidden = !r;
    action.hidden = !task.count && !r?.unread;
    action.textContent = task.count ? (task.watched ? '取消提醒' : '这轮结束叫我') : '标为已读';
    action.onclick = () => send(task.count ? (task.watched ? 'unwatch' : 'watch') : 'read', task.source);
  }
  ipcRenderer.on('quick:state', (_, s) => {
    choices('outfits', s.outfits, s.current, 'character');
    $('framing').hidden = !s.framing;
    pressed($('half'), !s.full);
    pressed($('full'), s.full);
    $('off').hidden = s.enabled;
    $('filter').hidden = $('tasks').hidden = !s.enabled;
    $('attention').checked = s.attention;
    s.tasks.forEach(taskRow);
    const idle = s.phase === 'idle';
    $('timer').textContent = idle ? '专注' : s.phase === 'focus' ? '专注中' : '休息中';
    $('hint').textContent = s.hold || (idle ? '沿用上次选择' : s.paused ? '已暂停' : '');
    $('running').hidden = idle;
    $('duration').hidden = $('start').hidden = !idle;
    const times = [...new Set([15, 25, 45, s.minutes])].sort((a,b) => a-b);
    choices('duration', times.map(n => [n, n + ' 分钟']), s.minutes, 'duration');
    $('clock').textContent = clock(s.seconds);
    $('pause').textContent = s.paused ? '继续' : '暂停';
    $('start').disabled = $('pause').disabled = !!s.hold;
    $('pause').onclick = () => send(s.paused ? 'resume' : 'pause');
    $('water').disabled = s.limit;
    $('water').textContent = s.limit ? '提醒已满' : s.water ? '喝水 ' + clock(s.water) + ' · 取消' : '10 分钟后提醒喝水';
    $('water').onclick = () => send('water', !s.water);
  });
  send('ready');
});
