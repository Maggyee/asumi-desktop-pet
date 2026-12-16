import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  EVENT_SIZE_64,
  EV_REL,
  REL_X,
  REL_Y,
  parsePointerDevices,
  createEvdevCursorState,
} = require('../electron/waylandEvdevCursor.cjs');

function makeEventBuf(events) {
  const buf = Buffer.alloc(events.length * EVENT_SIZE_64);
  events.forEach(([type, code, value], idx) => {
    const off = idx * EVENT_SIZE_64;
    buf.writeUInt16LE(type, off + 16);
    buf.writeUInt16LE(code, off + 18);
    buf.writeInt32LE(value, off + 20);
  });
  return buf;
}

test('parsePointerDevices selects mouse/touchpad event nodes and skips keyboard-only devices', () => {
  const sample = `
I: Bus=0011 Vendor=0001 Product=0001 Version=ab41
N: Name="AT Translated Set 2 keyboard"
H: Handlers=sysrq kbd event0
B: EV=120013
B: KEY=402000000 3803078f800d001 feffffdfffefffff fffffffffffffffe

I: Bus=0003 Vendor=046d Product=40bc Version=0111
N: Name="Logitech G304 X"
H: Handlers=sysrq kbd leds event19 mouse3
B: EV=12001f
B: REL=1943
B: ABS=100000000

I: Bus=0018 Vendor=04f3 Product=3202 Version=0100
N: Name="ELAN Touchpad"
H: Handlers=event18 mouse1
B: EV=1b
B: ABS=2e0800000000003
`;
  const devices = parsePointerDevices(sample);
  assert.equal(devices.length, 2);
  assert.equal(devices[0].path, '/dev/input/event19');
  assert.equal(devices[0].hasRelXY, true);
  assert.equal(devices[1].path, '/dev/input/event18');
  assert.equal(devices[1].hasAbsXY, true);
});

test('createEvdevCursorState integrates REL_X/REL_Y, ignores EV_KEY, clamps bounds, and supports anchorTo', () => {
  const st = createEvdevCursorState({ width: 1700, height: 1000, sensitivity: 1.0 });
  st.anchorTo(1300, 600);
  assert.equal(st.getPosition().x, 1300);
  assert.equal(st.getPosition().y, 600);

  // Move left (-100) and up (-50), plus a keyboard event (EV_KEY = 1) that must be ignored
  const buf = makeEventBuf([
    [1, 30, 1], // EV_KEY 'A' -> ignored!
    [EV_REL, REL_X, -100],
    [EV_REL, REL_Y, -50],
  ]);
  const moved = st.consumeBuffer('/dev/input/event19', buf, 1234);
  assert.equal(moved, true);
  assert.ok(st.getPosition().x < 1200, 'moving left decreases X');
  assert.ok(st.getPosition().y < 550, 'moving up decreases Y');
  assert.equal(st.getPosition().lastEventMs, 1234);

  // Clamping at edges
  st.consumeBuffer('/dev/input/event19', makeEventBuf([[EV_REL, REL_X, -99999]]), 1235);
  assert.equal(st.getPosition().x, 0);
});

test('idle EAGAIN retains a pointer until actual disconnect and disposal closes it once', () => {
  const { createWaylandEvdevCursorWatcher } = require('../electron/waylandEvdevCursor.cjs');
  const closed = [];
  let step = 0;
  const io = {
    readFileSync: () => 'H: Handlers=event19 mouse3\nB: REL=1943',
    openSync: () => 11,
    readSync: (_, buf) => {
      step++;
      if (step === 2) return makeEventBuf([[EV_REL, REL_X, 20]]).copy(buf);
      throw Object.assign(new Error('read'), { code: step < 4 ? 'EAGAIN' : 'ENODEV' });
    },
    closeSync: (fd) => closed.push(fd),
  };
  const watcher = createWaylandEvdevCursorWatcher({ width: 1000 }, io);
  assert.equal(watcher.getPosition().x, 500);
  assert.equal(watcher.isActive(), true);
  assert.ok(watcher.getPosition().x > 500);
  watcher.getPosition();
  assert.equal(watcher.isActive(), true);
  watcher.getPosition();
  assert.equal(watcher.isActive(), false);
  watcher.dispose();
  assert.deepEqual(closed, [11]);
});

test('touchpad ignores duplicate axes and secondary contacts, resets on finger lift', () => {
  const state = createEvdevCursorState({ width: 1000, height: 800 });
  const abs = (code, value) => [3, code, value];
  const feed = (...events) => state.consumeBuffer('touchpad', makeEventBuf(events));
  feed(abs(0x39, 11), abs(0x35, 80), abs(0x36, 60), abs(0, 80));
  feed(abs(0x35, 100), abs(0x2f, 1), abs(0x39, 12), abs(0x35, 250), abs(0, 250));
  assert.equal(state.getPosition().x, 509);
  feed(abs(0x2f, 0), abs(0x39, -1), abs(0x39, 13), abs(0x35, 375));
  assert.equal(state.getPosition().x, 509);
});
