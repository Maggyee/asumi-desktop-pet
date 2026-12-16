'use strict';
const { ipcRenderer } = require('electron');
const command = (type, data) => ipcRenderer.send('chat:command', type, data);
window.addEventListener('DOMContentLoaded', () => {
  if (process.argv.includes('--pet-panel-drag')) {
    document.body.classList.add('manual-drag');
    const bar = document.querySelector('header');
    const end = () => ipcRenderer.send('panel:drag', 'end');
    bar.onpointermove = e => {
      if (bar.hasPointerCapture(e.pointerId)) ipcRenderer.send('panel:drag', 'move', e.clientX, e.clientY);
    };
    bar.onpointerdown = e => {
      if (e.button !== 0 || e.target.closest('button, input, select')) return;
      bar.setPointerCapture(e.pointerId);
      ipcRenderer.send('panel:drag', 'start', e.clientX, e.clientY);
    };
    bar.onlostpointercapture = end;
    window.addEventListener('blur', end);
  }
  const $ = id => document.getElementById(id);
  const sources = [...document.querySelectorAll('nav button')];
  const main = document.querySelector('main');
  const thread = $('thread');
  const draft = $('draft');
  let state, source, settings = false, busy = false, response, lastText;
  let pendingTimer, pendingSource, compact = false, hintTimer;
  const picker = $('source');
  function hint(message = '') {
    clearTimeout(hintTimer);
    if (!compact) return;
    const local = picker.value === 'local';
    $('suggestions').hidden = !local || !!message || !!draft.value;
    $('hint').textContent = message || (local ? draft.value ? '仅在本机处理 · 试试「记住我喜欢钢琴」' : '' :
      '短回复显示在桌面 · ' + ($('context').checked ? '附带最近 6 轮' : '仅发本条'));
    if (message) hintTimer = setTimeout(() => hint(), 6500);
  }
  function compactMode(enabled) {
    compact = enabled;
    document.body.classList.toggle('compact', enabled);
    if (enabled) { clearSelection(); stopTune(); }
    draft.placeholder = enabled && picker.value === 'local' ? '说句话，或试试「专注 15 分钟」' : '和我说说吧…';
    if (enabled) hint();
  }
  function line(text, cls = '') {
    const el = document.createElement('div');
    el.className = 'bubble ' + cls;
    el.textContent = text;
    if (cls === 'mine' && source !== 'local' && [...text].length <= 80 && !/[\r\n]/.test(text)) {
      const save = button('记下', () => command('memory-settings', text));
      save.className = 'pin';
      save.title = '在本地小本子中编辑这句话';
      el.append(save);
    }
    thread.append(el);
    while (thread.childElementCount > 80) thread.firstChild.remove();
    thread.scrollTop = thread.scrollHeight;
    return el;
  }
  let selection, opening, audio;
  function button(label, click) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.onclick = click;
    return b;
  }
  function choices(items = []) {
    for (const row of [$('replies'), $('suggestions')]) {
      row.replaceChildren();
      for (const label of items) row.append(button(label, () => {
        if (source === 'local' && !busy && !draft.value.trim()) localSend(label);
      }));
    }
  }
  function localSend(text) {
    busy = true;
    updateButton();
    command('local', text);
  }
  function selectNotes() {
    const n = selection ? Number(!!selection.name) + selection.notes.length : 0;
    $('useMemory').textContent = n ? '本条记忆 · ' + n : '选择记忆';
    $('useMemory').classList.toggle('attached', !!n);
  }
  function clearSelection() {
    selection = null;
    $('book').hidden = true;
    $('entries').replaceChildren();
    selectNotes();
  }
  function preview({ name, notes, matches }) {
    const list = $('entries');
    list.replaceChildren();
    const add = (value, isName, matched) => {
      const row = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = !!(isName ? selection?.name === value : selection?.notes.includes(value));
      box.onchange = () => {
        selection ??= { name: '', notes: [] };
        if (isName) selection.name = box.checked ? value : '';
        else if (box.checked) selection.notes.push(value);
        else selection.notes = selection.notes.filter(note => note !== value);
        if (!selection.name && !selection.notes.length) selection = null;
        selectNotes();
      };
      row.append(box, document.createTextNode((isName ? '称呼 · ' : '') + value));
      if (matched) {
        const tag = document.createElement('small');
        tag.textContent = '相关';
        row.append(tag);
      }
      list.append(row);
    };
    if (name) add(name, true);
    for (const note of matches) add(note, false, true);
    for (const note of notes) if (!matches.includes(note)) add(note, false);
    if (!name && !notes.length) list.textContent = '还没留下记忆。点「管理」写下第一条。';
    $('book').hidden = false;
  }
  $('useMemory').onclick = () => {
    $('confirm').hidden = true;
    if ($('book').hidden) command('preview', draft.value);
    else $('book').hidden = true;
  };
  $('finish').onclick = () => { $('book').hidden = true; draft.focus(); };
  $('tools').onclick = () => {
    choices(['专注 25 分钟', '10分钟后提醒我喝水', '抱抱我', '猜拳', '一起听歌', '换个话题']);
    draft.focus();
  };
  $('manage').onclick = () => command('memory-settings');
  $('notebook').onclick = () => command('memory-settings', canSaveDraft() ? draft.value.trim() : '');
  function canSaveDraft() {
    const t = draft.value.trim();
    return source === 'local' && !!t && t.length <= 160 && [...t].length <= 80 && !/[\r\n]/.test(t);
  }

  // A short original phrase, synthesized only after a direct play click.
  // Neither notes nor audio are fetched from a service.
  function stopTune() {
    if (!audio) return;
    clearTimeout(audio.timer);
    command('tune', 0);
    audio.btn.textContent = '▶  ' + audio.name;
    void audio.ctx.close();
    audio = null;
  }
  function player(name) {
    const bell = name === '晴天八音盒';
    const notes = bell ? [76, 79, 83, 86, 83, 81, 79, null, 74, 78, 81, 83, 79, 76, 74, 79] :
      [64, 67, 71, null, 69, 67, 64, 62, 60, 64, 67, null, 66, 62, 59, 64];
    const btn = button('▶  ' + name, async () => {
      const same = audio?.btn === btn;
      stopTune();
      if (same) return;
      const ctx = new AudioContext();
      audio = { ctx, btn, name };
      btn.textContent = '■  停止播放';
      try {
        await ctx.resume();
        if (audio?.ctx !== ctx) return;
        const beat = bell ? .235 : .37;
        const play = (pitch, at, level, decay, color) => {
          const osc = ctx.createOscillator(), gain = ctx.createGain();
          osc.type = color;
          osc.frequency.value = 440 * Math.pow(2, (pitch - 69) / 12);
          gain.gain.setValueAtTime(0, at);
          gain.gain.linearRampToValueAtTime(level, at + .014);
          gain.gain.exponentialRampToValueAtTime(.0001, at + decay);
          osc.connect(gain).connect(ctx.destination);
          osc.start(at);
          osc.stop(at + decay + .01);
        };
        command('tune', beat);
        const start = ctx.currentTime + .03;
        notes.forEach((pitch, i) => {
          if (!pitch) return;
          const at = start + i * beat;
          play(pitch, at, bell ? .048 : .085, bell ? .71 : 1.35, bell ? 'sine' : 'triangle');
          play(pitch + 12, at, .014, .35, 'sine');
          if (i % 4 === 0) play([48, 45, 41, 43][i / 4], at, .057, 1.5, 'sine');
        });
        audio.timer = setTimeout(stopTune, (beat * 15 + 1.51) * 1000);
      } catch { if (audio?.ctx === ctx) stopTune(); }
    });
    btn.className = 'tune';
    thread.append(btn);
    thread.scrollTop = thread.scrollHeight;
  }
  function reset(keepDraft = false) {
    stopTune();
    thread.replaceChildren();
    const greeting = source === 'local' ? opening : null;
    $('topic').textContent = greeting?.choices?.includes('有进展了') ? '上次的事进展怎么样？' :
      greeting?.choices?.length === 2 ? greeting.text : '快捷对话';
    $('topic').title = greeting?.text || '';
    line(greeting?.text || (state.id === 'shiki' ? '这里是雪景四季！今天想听什么歌？' :
      state.id === 'asumi' || state.id === 'asumi_school' ? '学长，耳机分你一边。今天想聊什么？' : '我是' + state.name + '。今天想聊点什么？'));
    choices(greeting?.choices);
    $('confirm').hidden = true;
    if (!keepDraft) draft.value = '';
    $('context').checked = false;
    clearSelection();
    lastText = '';
    updateButton();
  }
  function updateButton() {
    $('send').disabled = !busy && !draft.value.trim();
    if (busy && source === 'local') $('send').disabled = true;
    $('send').textContent = busy && source !== 'local' ? '停止' : '发送';
    $('replies').hidden = source !== 'local' || !!draft.value;
    $('clear').disabled = busy;
    $('tools').disabled = busy || !!draft.value;
    $('notebook').textContent = canSaveDraft() ? '记下草稿' : '我的记忆';
    $('fold').disabled = busy && source === 'local';
    $('send').classList.toggle('stop', busy);
    picker.disabled = busy;
    $('switch').disabled = busy;
    $('context').disabled = busy;
    $('useMemory').disabled = busy;
    for (const button of sources) button.disabled = busy;
  }
  function render() {
    const local = source === 'local';
    const api = source === 'api';
    const config = state.config;
    const setup = !compact && api && (!config || settings);
    const consent = !compact && !local && !api && !state.assistant;
    $('name').textContent = state.name;
    $('tools').hidden = $('notebook').hidden = !local;
    $('history').hidden = $('useMemory').hidden = local;
    $('detail').textContent = local ? '本地陪伴 · 离线可用' : api ? (config?.model || '尚未设置接口') :
      (state.assistant ? '本机助手 · 使用账号额度' : '助手聊天未开启');
    $('api').hidden = !setup;
    $('consent').hidden = !consent;
    main.hidden = setup || consent;
    $('switch').hidden = local || consent || (api && !config);
    $('switch').textContent = api ? (setup ? '返回对话' : '接口设置') : '关闭助手聊天';
    $('clear').hidden = main.hidden;
    for (const button of sources) button.setAttribute('aria-pressed', String(button.dataset.source === source));
    if (setup) {
      $('endpoint').value = config?.url || 'https://api.openai.com/v1';
      $('model').value = config?.model || '';
      $('secret').placeholder = config?.keyed ? '留空沿用同一地址的密钥' : '密钥仅发往上方接口';
      $('stream').checked = config?.stream !== false;
      $('forget').disabled = !config;
      $('invalid').textContent = '';
    }
    $('secret').value = '';
    $('foot').textContent = local ? '仅主动记住的内容会保存 · 关闭后清空对话' : api ? 'Enter 发送 · Shift + Enter 换行 · 关闭窗口清空对话' :
      '使用助手现有登录 · CLI 可能另存记录 · Esc 停止';
    if (!main.hidden) {
      draft.focus();
      if (!compact) requestAnimationFrame(() => { thread.scrollTop = thread.scrollHeight; });
    }
    updateButton();
  }

  function submit() {
    if (busy) { if (source !== 'local') command('stop'); return; }
    if (main.hidden || !draft.value.trim()) return;
    $('confirm').hidden = true;
    if (source === 'local') {
      localSend(draft.value.trim());
      return;
    }
    if (compact && (picker.value !== source || (source === 'api' ? !state.config : !state.assistant))) {
      command('mode', false);
      return;
    }
    command('send', { provider: source, text: draft.value.trim(), context: $('context').checked,
      selection: compact ? null : selection });
    clearSelection();
  }
  function confirmClear(next) {
    pendingSource = next;
    $('question').textContent = next ? '切换后清空对话。草稿保留，不会自动发送。' : '清空本窗口的对话和草稿？';
    $('yes').textContent = next ? '保留草稿并切换' : '确认清空';
    $('book').hidden = true;
    $('confirm').hidden = false;
  }
  $('expand').onclick = () => command('mode', false);
  $('fold').onclick = () => {
    $('confirm').hidden = true;
    if (main.hidden) changeSource('local');
    picker.value = source;
    command('mode', true);
  };
  picker.onchange = () => {
    const next = picker.value;
    if (source === next) return;
    if (thread.childElementCount > 1) {
      picker.value = source;
      command('mode', false);
      confirmClear(next);
      return;
    }
    changeSource(next);
    if (next !== 'local' && (next === 'api' ? !state.config : !state.assistant)) command('mode', false);
    else compactMode(true);
    draft.focus();
  };
  function changeSource(next) {
    source = next;
    picker.value = next;
    settings = false;
    clearSelection();
    command('clear', true);
    render();
  }
  for (const button of sources) button.onclick = () => {
    const next = button.dataset.source;
    if (busy || next === source) return;
    if (thread.childElementCount > 1) return confirmClear(next);
    changeSource(next);
  };
  $('switch').onclick = () => {
    if (source !== 'api') return command('assistant', false);
    settings = !settings;
    render();
  };
  $('allow').onclick = () => command('assistant', true);
  $('save').onclick = () => command('configure', {
    url: $('endpoint').value, key: $('secret').value, model: $('model').value, stream: $('stream').checked,
  });
  $('forget').onclick = () => command('forget');
  $('clear').onclick = () => confirmClear();
  $('no').onclick = () => { $('confirm').hidden = true; };
  $('yes').onclick = () => pendingSource ? changeSource(pendingSource) : command('clear');
  $('dismiss').onclick = () => window.close();
  $('send').onclick = submit;
  draft.oninput = () => { updateButton(); hint(); };
  draft.onkeydown = e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      if (!busy) submit();
    }
  };
  window.onkeydown = e => {
    if (e.key === 'Escape' && !e.isComposing) {
      if (busy) command('stop');
      else if (!$('book').hidden) $('book').hidden = true;
      else if (!$('confirm').hidden) $('confirm').hidden = true;
      else window.close();
    }
  };
  ipcRenderer.on('chat:event', (_, event) => {
    if (event.type === 'focus') {
      if (compact) {
        draft.focus();
        if (!busy && !draft.value) hint();
      }
      return;
    }
    if (event.type === 'mode') {
      picker.value = source;
      compactMode(event.compact);
      render();
    } else if (event.type === 'local') {
      busy = false;
      if (event.text) {
        $('topic').textContent = '快捷对话';
        $('topic').title = '';
        line(event.input, 'mine');
        line(event.text);
        if (event.tune) player(event.tune);
        choices(event.choices);
        if (draft.value.trim() === event.input) draft.value = '';
      } else if (!compact) line(event.hint, 'waiting');
      hint(event.hint || (event.choices?.length ? '' : event.text));
      draft.focus();
    } else if (event.type === 'preview') {
      if (!compact && !busy && source !== 'local' && !main.hidden) preview(event);
    } else if (event.type === 'memory-changed') {
      clearSelection();
      if (source === 'local') {
        $('topic').textContent = '快捷对话';
        $('topic').title = '';
        choices(['你记得什么', '一起听歌', '猜拳']);
      }
    } else if (event.type === 'status') {
      if (!state) compactMode(event.compact);
      if (state && (source === 'api' || source === 'local') && state.assistant !== event.assistant) {
        state = event;
        return;
      }
      state = event;
      if (!source) {
        source = 'local';
        opening = state.opening;
        if (/^[a-zA-Z0-9_-]+$/.test(state.id)) {
          $('avatar').onerror = () => { $('avatar').onerror = null; $('avatar').src = 'tray-icon.png'; };
          $('avatar').src = '../public/characters/' + state.id + '/avatar.png';
        }
        reset();
      }
      render();
    } else if (event.type === 'invalid') {
      $('invalid').textContent = event.text;
    } else if (event.type === 'configured') {
      settings = false;
      render();
    } else if (event.type === 'clear') {
      opening = event.opening;
      reset(event.keepDraft);
      hint();
    } else if (event.type === 'start') {
      busy = true;
      lastText = event.text;
      line(lastText, 'mine');
      draft.value = '';
      hint('正在思考… · Esc 停止');
      response = line('正在想…', 'waiting');
      pendingTimer = setTimeout(() => {
        if (busy && response.classList.contains('waiting')) response.textContent = '正在等回复，可以随时停止…';
      }, 8000);
    } else if (event.type === 'delta' && busy) {
      const near = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 60;
      if (response.classList.contains('waiting')) { response.textContent = ''; response.className = 'bubble'; }
      response.append(document.createTextNode(event.text));
      if (near) thread.scrollTop = thread.scrollHeight;
    } else if (['done', 'cancel', 'error'].includes(event.type)) {
      clearTimeout(pendingTimer);
      hint(event.type === 'done' ? '回复已收到 · 点右上角展开查看' : event.text);
      if (event.type !== 'done') {
        if (busy && response?.classList.contains('waiting')) response.remove();
        line(event.text, event.type === 'cancel' ? 'waiting' : 'error');
        if (!draft.value && busy) draft.value = lastText;
      }
      response = null;
      busy = false;
      draft.focus();
    }
    updateButton();
    // The composer and chips can change height while a reply is being added.
    if (['local', 'start', 'clear', 'error', 'cancel'].includes(event.type) && !compact) {
      thread.scrollTop = thread.scrollHeight;
    }
  });
  command('ready');
});
