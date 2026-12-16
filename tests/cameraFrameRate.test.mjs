import test from 'node:test';
import assert from 'node:assert/strict';
import camera from '../electron/cameraFrameRate.cjs';

const rgb = { name: 'Built-in RGB', usb: '1234:5678', path: '/dev/video2', sysPath: '/usb/rgb' };
const ir = { ...rgb, name: 'Built-in IR', path: '/dev/video0', sysPath: '/usb/ir' };
const label = rgb.name + ' (' + rgb.usb + ')';

test('match only a unique camera, even with shared RGB/IR IDs', () => {
  assert.equal(camera.matchCamera(label, [ir, rgb]), rgb);
  assert.equal(camera.matchCamera(rgb.name, [ir, rgb]), rgb);
  assert.equal(camera.matchCamera(label, [rgb, { ...rgb }]), null);
  assert.equal(camera.matchCamera('/dev/video2', [rgb]), null);
  assert.equal(camera.matchCamera('Built-in RGB (1111:2222)', [rgb]), null);
});

test('USB interface labels distinguish integrated RGB and infrared cameras', () => {
  const color = { ...rgb, interfaceName: 'Integrated Camera' };
  const infrared = { ...ir, interfaceName: 'Integrated IR Camera' };
  const track = 'Integrated Camera (1234:5678)';
  assert.equal(camera.matchCamera(track, [infrared, color]), color);
  assert.equal(camera.matchCamera(track, [infrared]), null);
  assert.equal(camera.matchCamera(track, [color, { ...color, path: '/dev/video8' }]), null);
});

test('restore exposure priority exactly once and only when changed by the pet', () => {
  let state = '1';
  const changes = [];
  const controller = camera.createCameraFrameRate(() => [ir, rgb], (device, value) => {
    assert.equal(device, rgb);
    if (value !== undefined) changes.push(state = value);
    return state;
  });
  assert.equal(controller.acquire(label), true);
  controller.release();
  controller.release();
  assert.deepEqual(changes, ['0', '1']);
  state = '0';
  controller.acquire(label);
  controller.release();
  assert.deepEqual(changes, ['0', '1']);
});

test('do not write to a replacement device or fail when V4L2 is missing', () => {
  let device = rgb;
  const writes = [];
  const controller = camera.createCameraFrameRate(() => [device], (_, value) => {
    if (value !== undefined) writes.push(value);
    return '1';
  });
  controller.acquire(label);
  device = { ...rgb, sysPath: '/usb/different' };
  controller.release();
  assert.deepEqual(writes, ['0']);
  const missing = camera.createCameraFrameRate(() => [rgb], () => { throw new Error('ENOENT'); });
  assert.equal(missing.acquire(label), false);
});
