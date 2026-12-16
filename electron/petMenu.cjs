'use strict';

// Both the window and system tray use this two-level menu. Recovery actions
// move to the top when the pet itself can no longer receive a right click.
function petMenuTemplate(state, { wayland, pointerActive, supportsCameraRate, workEnabled, layerSupported, musicState }, actions) {
  const separator = () => ({ type: 'separator' });
  const checkbox = (label, checked, change) => ({
    label, type: 'checkbox', checked, click: item => change(item.checked),
  });
  const option = (label, key, type) => checkbox(label, state[key], enabled => {
    if (actions.preference) return actions.preference({ [key]: enabled });
    state[key] = enabled;
    if (type === 'steady-camera') actions.updateCameraRate();
    else actions.send({ type, enabled });
    actions.refresh();
  });

  const recovery = [];
  const windowItems = [];
  if (state.visible) {
    windowItems.push({ label: '隐藏桌宠', click: () => actions.visible(false) });
  } else {
    recovery.push({ label: '显示桌宠', click: () => actions.visible(true) });
  }
  if (state.clickThroughLocked) {
    recovery.push({ label: '解除鼠标穿透', click: () => actions.lock(false) });
  } else {
    windowItems.push(checkbox(wayland ? '鼠标穿透（托盘可解除）' : '鼠标穿透（Ctrl + 左键）',
      false, actions.lock));
  }
  windowItems.push({ label: '重置位置与大小', click: actions.reset });
  if (layerSupported) windowItems.push(option('全屏置顶', 'gameOverlay', 'game-overlay'));
  if (wayland) {
    const status = !state.visible ? '已暂停' : pointerActive ? '按鼠标位移估算' : '仅窗口提示';
    windowItems.push(separator(), { label: '框外跟随 · ' + status, enabled: false });
  }

  const faceItems = [
    { label: '调整视线与眨眼…', click: () => actions.settings('面捕') },
    { label: '校准直视', enabled: state.webcamActive, click: () => actions.send({ type: 'calibrate' }) },
    separator(),
    option('自动眨眼（忽略真人闭眼）', 'autoLids', 'auto-lids'),
  ];
  if (supportsCameraRate) {
    const unavailable = state.webcamActive && state.steadyCamera && !state.steadyActive;
    faceItems.push(option(unavailable ? '优先稳帧（设备不支持）' : '优先稳帧（暗处可能偏暗）',
      'steadyCamera', 'steady-camera'));
  }

  const companion = state.companion;
  const timer = [];
  if (companion) {
    const phase = companion.phase === 'focus' ? '专注' : '休息';
    if (companion.phase === 'idle') {
      timer.push({ label: '开始专注 · ' + state.focusMinutes + ' 分钟', enabled: !companion.hold,
        click: () => actions.companion('start') });
    } else {
      timer.push({ label: (companion.paused ? '继续' : '暂停') + phase, enabled: !companion.hold,
        click: () => actions.companion(companion.paused ? 'resume' : 'pause') },
        { label: '结束本轮', click: () => actions.companion('stop') });
    }
    timer.push({ label: '陪伴与提醒…', click: () => actions.settings('陪伴') },
      { label: '番茄钟设置…', click: () => actions.settings('专注') }, separator());
  }

  const items = [
    ...(recovery.length ? [...recovery, separator()] : []),
    checkbox('摄像头面捕', state.webcamActive, () => actions.send({ type: 'toggle-webcam' })),
    checkbox('麦克风口型', state.audioActive, () => actions.send({ type: 'toggle-audio' })),
    separator(),
    { label: '面捕设置', submenu: faceItems },
  ];
  if (state.characters.length > 1) {
    const submenu = state.characters.map(ch => ({
      label: ch.id === 'asumi' ? (ch.name || '锦明日海') + ' · 冬装' : ch.name || ch.id,
      type: 'radio',
      checked: ch.id === state.characterId,
      click: () => {
        if (state.characterId === ch.id) return;
        state.characterId = ch.id;
        actions.send({ type: 'select-character', characterId: ch.id });
        actions.refresh();
      },
    }));
    if (state.characters.some(ch => ch.id === state.characterId && ch.supportsFullBody)) {
      // A separator keeps the outfit and camera radio groups independent.
      submenu.push(separator(), ...[false, true].map(fullBody => ({
        label: fullBody ? '全身' : '近景',
        type: 'radio',
        checked: !!state.fullBody === fullBody,
        click: () => actions.preference({ fullBody }),
      })));
    }
    items.push({ label: '切换角色', submenu });
  }
  items.push(
    { label: '窗口与跟随', submenu: windowItems },
    { label: '桌宠设置', submenu: [
      ...(actions.chat ? [{ label: '聊一聊…', click: actions.chat }, separator()] : []),
      ...(musicState ? [option('跟随系统音乐' + (state.musicFollow ?
        ({ filtered: ' · 等待音乐播放器', missing: ' · 播放器检测不可用',
          connecting: ' · 正在连接', playing: ' · 律动中', waiting: ' · 等待播放', paused: ' · 已暂停', retry: ' · 正在重连' }[musicState] || '') : ''),
        'musicFollow', 'music-follow')] : []),
      ...timer,
      actions.closeSettings
        ? { label: '关闭设置面板', click: actions.closeSettings }
        : { label: '打开设置面板…', click: () => actions.settings('动作') },
      { label: '隐私与 AI 联动…', click: () => actions.settings('隐私') },
      ...(actions.workLink ? [checkbox('工作联动', !!workEnabled, actions.workLink)] : []),
      separator(),
      option('节能模式（30 帧）', 'powerSave', 'power-save'),
      option('显示实时帧率', 'showFps', 'show-fps'),
    ] },
    separator(),
    { label: '退出桌宠', click: actions.quit },
  );
  return items;
}

module.exports = { petMenuTemplate };
