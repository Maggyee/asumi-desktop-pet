'use strict';
const { ipcRenderer } = require('electron');
const pages = {
  面捕: [
    ['eyeSensitivity', '视线灵敏度', '', 0.05],
    ['petBlinkThreshold', '眨眼阈值', '', 0.01],
    ['headSensitivity', '转头幅度', '', 0.05],
    ['smoothing', '平滑度', '', 0.05],
    ['autoLids', '自动眨眼', '开启后忽略真人闭眼，按自然节奏眨眼'],
  ],
  动作: [
    ['musicFollow', '跟随系统音乐', '默认只在音乐播放器播放时跟随系统输出。只在本机分析，不保存音频，不开启麦克风。'],
    ['musicPlayersOnly', '仅跟随音乐播放器', '识别 Open Orpheus、Spotify 等播放器。浏览器和游戏单独发声时不律动。若播放器不受支持，可关闭此项跟随全部系统声音。'],
    ['musicStrength', '律动幅度', '', 0.05],
    ['touchStrength', '互动强度', '调到 0 可关闭摸头、戳脸与拖动回弹', 0.05],
    ['touchLines', '触摸时回应', '摸头、轻抚头发或戳脸后，偶尔说一句话'],
    ['idleMotion', '待机小动作', '鼠标停下后偶尔眺望或歪头'],
  ],
  陪伴: [
    ['doubleClickChat', '双击打开旧快捷输入', '关闭时双击打开快捷操作，右键仍可进入聊天'],
    ['conversationMinutes', '主动搭话', '空闲时偶尔聊一句。专注、全屏和助手工作时不打扰'],
    ['dayRhythm', '跟随本地作息', '早晨更活泼，入夜后放慢动作'],
    ['fullscreenQuiet', '全屏免打扰', '全屏时暂停计时、提醒和气泡。置顶时保留面捕和动作'],
    ['companionPaused', '暂停陪伴', '暂停计时、提醒和心情变化，保留基础互动'],
    ['rememberBond', '记住好感度', '只保存各角色的分数，关闭后删除本地存档'],
  ],
  记忆: [],
  专注: [
    ['focusMinutes', '专注时长'],
    ['breakMinutes', '休息时长'],
    ['waterMinutes', '喝水提醒'],
    ['moveMinutes', '久坐提醒'],
  ],
  性能: [
    ['gameOverlay', '全屏置顶', '沿用桌面位置和大小，保留面捕和动作，点击穿透'],
    ['powerSave', '节能模式', '渲染上限降至 30 帧，减少面捕计算量'],
    ['showFps', '显示实时帧率', '在桌宠旁查看采集、识别和渲染帧率'],
    ['steadyCamera', '优先稳帧', '减少暗处自动降帧，画面可能稍暗。仅部分摄像头支持。'],
  ],
  隐私: [
    ['assistant', '助手聊天', '可用 Codex 或 AGY 的本机登录发送消息，可能消耗额度'],
    ['agent', '工作联动', '自动显示任务状态，允许助手发送短消息和动作'],
  ],
};
const notes = {
  面捕: '低头时容易闭眼，可以调高眨眼阈值。平滑度越高，动作越稳，响应也会稍慢。',
  动作: '在头发上轻轻来回移动鼠标，或短按脸颊。按住拖动即可移动窗口。面捕时保留你的头部和视线动作。',
  专注: '一轮包含专注和休息。专注时积累的提醒会合并到休息时显示。时长调整从下一轮生效。',
  性能: '互动和音乐播放时以 60 帧为目标，安静后由 30 帧逐步降至 15、12 帧。隐藏时停绘。实际帧率受设备、光线和负载影响。',
  隐私: '工作联动记住上次选择。助手聊天重启后关闭，助手可能保留会话。开启联动后，同一系统账号下的程序也能发送消息和动作。',
};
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
  const $ = selector => document.querySelector(selector);
  let page = '面捕';
  let state;
  const controls = new Map();
  function element(tag, text = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  }
  const sendCommand = command => ipcRenderer.send('settings:companion-command', command);
  function updateCompanion() {
    const c = state.companion;
    if (page === '陪伴') {
      $('#mood').textContent = c.hold || c.period + ' · ' + c.mood;
      $('#score').textContent = '好感度  ' + c.bond + ' / 100';
      $('#bond').value = c.bond;
      $('#detail').textContent = '本次已完成 ' + c.rounds + ' 轮专注 · 摸头、戳脸也能增进好感';
    }
    if (page === '专注') {
      const idle = c.phase === 'idle';
      const s = idle ? state.values.focusMinutes * 60 : c.seconds;
      $('#time').textContent = String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
      $('#timerState').textContent = c.hold || (idle ? '番茄钟' :
        (c.phase === 'focus' ? '专注' : '休息') + (c.paused ? ' · 已暂停' : '中'));
      $('#primary').textContent = idle ? '开始专注' : c.paused ? '继续' : '暂停';
      $('#primary').disabled = !!c.hold;
      $('#primary').onclick = () => sendCommand(idle ? 'start' : c.paused ? 'resume' : 'pause');
      $('#end').hidden = idle;
      $('#end').onclick = () => sendCommand('stop');
    }
    if (c.error && page === '陪伴') $('#status').textContent = c.error;
  }
  function updateMusic() {
    if (page !== '动作' || !state.music) return;
    const { state: mode, energy = 0, period = 0 } = state.music;
    const enabled = state.values.musicFollow;
    const strength = controls.get('musicStrength');
    strength.input.disabled = !enabled;
    $('#musicSignal').hidden = !enabled;
    const status = { filtered: '等待音乐播放器', missing: '播放器检测不可用，请检查 playerctl', off: '正在连接', connecting: '正在连接', waiting: '等待播放', paused: '已暂停',
      playing: '律动中', retry: '连接失败，将自动重试' };
    const label = status[mode] + (period ? ' · 约 ' + Math.round(60000 / period) + ' BPM' : '');
    if ($('#musicStatus').textContent !== label) $('#musicStatus').textContent = label;
    $('#musicLevel').value = energy;
  }
  function update() {
    for (const [key, { input, output }] of controls) {
      const value = state.values[key];
      if (input.tagName === 'SELECT') input.value = String(value);
      else if (input.type === 'range') {
        input.value = value;
        const ratio = (input.valueAsNumber - input.min) / (input.max - input.min);
        input.style.setProperty('--fill', (ratio * 100) + '%');
        output.textContent = Math.round(value * 100) + '%';
      } else input.checked = value;
    }
    updateMusic();
    const threshold = controls.get('petBlinkThreshold');
    if (threshold) {
      threshold.input.disabled = state.values.autoLids;
      if (state.values.autoLids) threshold.output.textContent = '自动眨眼中';
    }
    $('#reset').hidden = page === '记忆' || page === '隐私' && !state.values.agent;
    $('#status').textContent = state.error || (page === '隐私' ?
      '摄像头' + (state.camera ? '已开启' : '已关闭') + '  ·  麦克风' + (state.mic ? '已开启' : '已关闭')
      : '调整即时生效，偏好自动保存');
    if (page === '记忆') {
      $('#status').textContent = state.memoryError || '保存在本机 · 默认不发送给 AI';
      listMemory();
    }
    updateCompanion();
  }
  function listMemory() {
    const list = $('#memories');
    const { name, notes } = state.memory;
    list.replaceChildren();
    const filter = $('#filter').value.toLowerCase().trim();
    $('#count').textContent = notes.length + ' / 20';
    const edit = (action, text) => {
      const form = $('#noteForm');
      form.dataset.action = action;
      form.dataset.previous = text;
      const input = $('#noteText');
      input.maxLength = action === 'name' ? 24 : 160;
      input.value = text;
      input.placeholder = action === 'name' ? '希望她怎么称呼你？' : '想让她记住什么？';
      $('#saveNote').textContent = '保存';
      $('#saveNote').disabled = !text;
      $('#cancelEdit').hidden = false;
      input.focus();
      input.select();
    };
    const add = (type, text, isName) => {
      if (filter && !(type + text).toLowerCase().includes(filter)) return;
      const row = element('div');
      const tag = element('small', type);
      const rename = element('button', isName && !text ? '设置' : '编辑');
      rename.onclick = () => edit(isName ? 'name' : 'edit', text);
      row.append(tag, element('span', text || '还没设置称呼'), rename);
      if (text) {
        const remove = element('button', '忘记');
        const requestRemoval = () => {
          remove.textContent = '确认忘记';
          remove.classList.add('danger');
          remove.onclick = () => ipcRenderer.send('settings:memory', state.characterId,
            isName ? 'forgetName' : 'remove', text);
          remove.onblur = () => {
            remove.textContent = '忘记';
            remove.classList.remove('danger');
            remove.onclick = requestRemoval;
          };
        };
        remove.onclick = requestRemoval;
        row.append(remove);
      }
      list.append(row);
    };
    add('称呼', name, true);
    for (let i = notes.length - 1; i >= 0; i--) add(state.categories[i], notes[i], false);
    $('#forgetAll').hidden = (!name && !notes.length) || !!$('.memory .confirm');
    if (!list.childElementCount) list.append(element('small', '没有匹配的记忆。'));
    if (!notes.length && !filter) list.append(element('small', '试试说「我喜欢钢琴曲」或「我最近在做游戏」，再点「记住这句」。'));
  }
  function resetForm() {
    const form = $('#noteForm');
    form.dataset.action = 'add';
    form.dataset.previous = '';
    const input = $('#noteText');
    input.value = '';
    input.maxLength = 160;
    input.placeholder = '想让她记住什么？';
    $('#saveNote').textContent = '记住';
    $('#saveNote').disabled = true;
    $('#cancelEdit').hidden = true;
  }
  function memoryPage(main) {
    const section = element('section');
    section.className = 'memory';
    const asumi = state.characterId === 'asumi' || state.characterId === 'asumi_school';
    const title = element('div');
    title.className = 'memory-title';
    const count = element('small');
    count.id = 'count';
    title.append(element('strong', asumi ? '锦明日海的小本子' : state.characterId === 'shiki' ?
      '雪景四季的小本子' : '当前角色的记忆'), count);
    section.append(title, element('small', asumi ? '冬装与校服共用，雪景四季单独保存。' : '这里的记忆只属于当前角色。'));
    const form = element('form');
    form.id = 'noteForm';
    const input = element('input');
    input.id = 'noteText';
    input.autocomplete = 'off';
    input.setAttribute('aria-label', '记忆内容');
    const save = element('button', '记住');
    save.id = 'saveNote';
    const cancel = element('button', '取消');
    cancel.type = 'button';
    cancel.id = 'cancelEdit';
    cancel.onclick = resetForm;
    input.oninput = () => { save.disabled = !input.value.trim(); };
    form.onsubmit = e => {
      e.preventDefault();
      if (input.value.trim()) ipcRenderer.send('settings:memory', state.characterId,
        form.dataset.action, input.value.trim(), form.dataset.previous);
    };
    form.append(input, cancel, save);
    const list = element('div');
    list.id = 'memories';
    const filter = element('input');
    filter.id = 'filter';
    filter.type = 'search';
    filter.placeholder = '搜索内容或分类';
    filter.setAttribute('aria-label', '搜索记忆');
    filter.oninput = listMemory;
    const clear = element('button', '清空当前角色记忆');
    clear.id = 'forgetAll';
    clear.className = 'danger';
    clear.onclick = () => {
      const row = element('div');
      row.className = 'confirm';
      const cancel = element('button', '取消');
      const confirm = element('button', '确认清空');
      confirm.className = 'danger';
      const id = state.characterId;
      row.append(element('small', '删除当前角色的称呼与全部记忆？'), cancel, confirm);
      section.append(row);
      clear.hidden = true;
      cancel.onclick = () => { row.remove(); listMemory(); };
      confirm.onclick = () => { row.remove(); ipcRenderer.send('settings:memory', id, 'clear', ''); };
      cancel.focus();
    };
    section.append(form, filter, list, clear, element('small', '每条最多 80 个字。使用 AI 时，只附带你为这一条消息勾选的记忆。请勿记录敏感信息。'));
    main.append(section);
    resetForm();
  }
  function render() {
    for (const btn of $('nav').children) btn.setAttribute('aria-pressed', String(btn.textContent === page));
    $('#reset').textContent = page === '隐私' ? '停止当前动作' : '恢复本页默认值';
    const main = $('main');
    main.replaceChildren();
    main.scrollTop = 0;
    controls.clear();
    if (page === '记忆') memoryPage(main);
    if (page === '专注' || page === '陪伴') {
      main.append($(page === '专注' ? '#clock' : '#companionship').content.cloneNode(true));
    }
    for (const [key, title, hint, step] of pages[page]) {
      if (key.startsWith('music') && !state.music) continue;
      if (key === 'steadyCamera' && !state.supportsRate) continue;
      if ((key === 'agent' || key === 'assistant') && !state.standalone) continue;
      if (key === 'gameOverlay' && !state.layerSupported) continue;
      if (key === 'fullscreenQuiet' && !state.fullscreenSupported) continue;
      const label = element('label');
      const choices = state.choices[key];
      const input = element(choices ? 'select' : 'input');
      const output = element('output');
      label.className = 'row';
      if (choices) {
        for (const minutes of choices) {
          const option = element('option', minutes === 0 ? '关闭' :
            (choices[0] === 0 ? '每 ' : '') + minutes + ' 分钟');
          option.value = String(minutes);
          input.append(option);
        }
      } else input.type = step ? 'range' : 'checkbox';
      input.name = key;
      input.setAttribute('aria-label', title);
      const caption = element('span', title);
      label.append(caption, input);
      if (step) {
        [input.min, input.max] = state.limits[key];
        input.step = step;
        label.classList.add('range');
        caption.className = 'title';
        caption.append(output);
        if (hint) label.append(element('small', hint));
      } else if (hint) caption.append(element('small', hint));
      input.oninput = () => {
        const value = choices ? Number(input.value) : step ? input.valueAsNumber : input.checked;
        state.values[key] = value;
        update();
        ipcRenderer.send('settings:change', { [key]: value });
      };
      controls.set(key, { input, output });
      main.append(label);
      if (key === 'musicFollow') {
        const row = element('div');
        row.id = 'musicSignal';
        const level = element('progress');
        level.id = 'musicLevel';
        level.max = 1;
        level.setAttribute('aria-label', '系统播放音量');
        const status = element('small');
        status.id = 'musicStatus';
        row.append(status, level);
        main.append(row);
      }
    }
    if (notes[page]) {
      const note = element('p', notes[page]);
      note.className = 'note';
      main.append(note);
    }
    if (page === '陪伴') {
      const clear = element('button', '清除陪伴记录');
      clear.className = 'clear';
      clear.onclick = () => {
        const confirm = element('button', '确认清除');
        const cancel = element('button', '取消');
        const row = element('div');
        row.className = 'confirm';
        row.append(element('small', '清除所有角色好感度和专注次数？'), cancel, confirm);
        confirm.className = 'danger';
        cancel.onclick = () => row.replaceWith(clear);
        confirm.onclick = () => { sendCommand('clear'); row.replaceWith(clear); };
        clear.replaceWith(row);
        cancel.focus();
      };
      main.append(clear);
    }
    if (page === '隐私') {
      if (state.canCopy) {
        main.append(element('strong', '手动控制与消息'), element('small', '自动联动请在助手的 /hooks 中检查。下方命令仅登记 MCP 工具，已登记可跳过。'));
        const buttons = element('div');
        buttons.className = 'clients';
        for (const [key, text] of [['codex', '复制 Codex 命令'], ['agy', '复制 AGY 命令']]) {
          const copy = element('button', text);
          copy.onclick = () => ipcRenderer.send('settings:agent-control', key);
          buttons.append(copy);
        }
        main.append(buttons);
      }
      main.append(element('small', '摄像头和麦克风每次启动时都关闭，需要从右键菜单手动开启。'));
    }
    update();
  }
  for (const name of Object.keys(pages)) {
    const btn = element('button', name);
    btn.onclick = () => { page = name; render(); };
    $('nav').append(btn);
  }
  ipcRenderer.on('settings:memory-result', (_, error) => {
    if (page !== '记忆') return;
    $('#status').textContent = error || '记忆已更新';
    if (!error) {
      resetForm();
      $('#filter').value = '';
      listMemory();
    }
  });
  ipcRenderer.on('settings:copied', (_, client) => {
    $('#status').textContent = '已复制 ' + (client === 'agy' ? 'AGY' : 'Codex') + ' 登记命令';
  });
  $('#reset').onclick = () => page === '隐私'
    ? ipcRenderer.send('settings:agent-control', 'stop')
    : ipcRenderer.send('settings:change',
      Object.fromEntries([...controls.keys()].filter(k => k !== 'rememberBond')
        .map(k => [k, state.defaults[k]])));
  $('#dismiss').onclick = $('#close').onclick = () => window.close();
  window.onkeydown = event => { if (event.key === 'Escape' && !event.isComposing) window.close(); };
  ipcRenderer.on('settings:music', (_, music) => {
    if (!state?.music) return;
    state.music = music;
    updateMusic();
  });
  ipcRenderer.on('settings:companion', (_, companion) => {
    if (!state) return;
    state.companion = companion;
    updateCompanion();
  });
  ipcRenderer.on('settings:state', (_, next) => {
    const editing = page === '记忆' && !!$('#noteText')?.value && state?.characterId === next.characterId;
    const redraw = !state || (next.page && next.page !== page) || state.characterId !== next.characterId;
    state = next;
    if (next.page) page = next.page;
    if (redraw) render();
    else update();
    if (page === '记忆' && next.noteDraft) {
      if (editing) {
        $('#status').textContent = '请先保存或取消当前编辑，再选择要记住的句子';
        return;
      }
      resetForm();
      $('#noteText').value = next.noteDraft;
      $('#saveNote').disabled = false;
      $('#cancelEdit').hidden = false;
      $('#noteText').focus();
      $('#status').textContent = '可以先修改这句话，点「记住」才会保存';
    }
  });
  ipcRenderer.send('settings:ready');
});
