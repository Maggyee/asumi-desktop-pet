import test from 'node:test';
import assert from 'node:assert/strict';
import menu from '../electron/petMenu.cjs';

function fixture(overrides = {}, capabilities = {}) {
  const state = {
    characters: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], characterId: 'a',
    visible: true, clickThroughLocked: false, webcamActive: false, audioActive: false,
    autoLids: false, steadyCamera: true, steadyActive: false, powerSave: false, showFps: false,
    ...overrides,
  };
  const events = [];
  const actions = {
    send: event => events.push(event), refresh: () => {},
    visible: value => { state.visible = value; },
    lock: value => { state.clickThroughLocked = value; },
    updateCameraRate: () => events.push('rate'),
    quit: () => events.push('quit'), reset: () => events.push('reset'),
  };
  const template = () => menu.petMenuTemplate(state,
    { wayland: true, pointerActive: true, supportsCameraRate: true, ...capabilities }, actions);
  const find = (...labels) => labels.reduce((parent, label) =>
    parent.submenu.find(item => item.label?.startsWith(label)), { submenu: template() });
  return { state, template, events, find };
}

test('seven primary entries with direct camera and mic controls, no third level', () => {
  const { template, find, events, state } = fixture();
  const items = template().filter(i => i.label);
  assert.equal(items.length, 7);
  assert.ok(items.every(i => !i.submenu?.some(sub => sub.submenu)));
  for (const item of items.slice(0, 2)) item.click({ checked: true });
  assert.deepEqual(events, [{ type: 'toggle-webcam' }, { type: 'toggle-audio' }]);
  assert.equal(find('面捕设置', '校准').enabled, false);
  state.webcamActive = true;
  assert.equal(find('面捕设置', '校准').enabled, true);
  assert.equal(find('摄像头面捕').checked, true);
  find('切换角色', 'B').click();
  assert.equal(find('切换角色', 'B').checked, true);
  assert.equal(find('切换角色', 'A').checked, false);
});

test('lock and hide promote recovery actions without duplicating menu entries', () => {
  const { template, find } = fixture();
  find('窗口与跟随', '鼠标穿透').click({ checked: true });
  assert.equal(template()[0].label, '解除鼠标穿透');
  find('窗口与跟随', '隐藏').click();
  assert.equal(template()[0].label, '显示桌宠');
  assert.equal(find('窗口与跟随', '隐藏'), undefined);
  find('显示桌宠').click();
  find('解除鼠标穿透').click();
  assert.equal(template()[0].label, '摄像头面捕');
  assert.equal(find('窗口与跟随', '鼠标穿透').checked, false);
});

test('submenu checkmarks and actions stay in sync across menu rebuilds', () => {
  const { find, events } = fixture();
  for (const [parent, name] of [['面捕设置', '自动眨眼'], ['桌宠设置', '节能'], ['桌宠设置', '显示实时']]) {
    find(parent, name).click({ checked: true });
    assert.equal(find(parent, name).checked, true);
  }
  find('面捕设置', '优先稳帧').click({ checked: false });
  assert.equal(find('面捕设置', '优先稳帧').checked, false);
  assert.deepEqual(events, [
    { type: 'auto-lids', enabled: true }, { type: 'power-save', enabled: true },
    { type: 'show-fps', enabled: true }, 'rate',
  ]);
});

test('unavailable groups are omitted and no Wayland status appears elsewhere', () => {
  const { find } = fixture({ characters: [] }, { wayland: false, supportsCameraRate: false });
  assert.equal(find('切换角色'), undefined);
  assert.equal(find('面捕设置', '优先稳帧'), undefined);
  assert.equal(find('窗口与跟随', '框外跟随'), undefined);
});

test('settings close and work link follow the actual panel and agent state', () => {
  const state = { characters: [], visible: true };
  const options = { workEnabled: false };
  const actions = { workLink: enabled => { options.workEnabled = enabled; } };
  const items = () => menu.petMenuTemplate(state, options, actions).find(x => x.label === '桌宠设置').submenu;
  const work = () => items().find(x => x.label?.startsWith('工作联动'));
  assert.equal(work().label, '工作联动');
  assert.equal(work().checked, false);
  work().click({ checked: true });
  assert.equal(work().checked, true);
  actions.closeSettings = () => { delete actions.closeSettings; };
  assert.ok(!items().some(x => x.label?.startsWith('打开设置')));
  items().find(x => x.label === '关闭设置面板').click();
  assert.ok(items().some(x => x.label?.startsWith('打开设置')));
  assert.equal(work().checked, true);
  work().click({ checked: false });
  assert.equal(work().checked, false);
  delete actions.workLink;
  assert.equal(work(), undefined);
});
