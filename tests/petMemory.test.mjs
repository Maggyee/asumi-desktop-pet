import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import memory from '../electron/petMemory.cjs';
import local from '../electron/petQuick.cjs';
import chat from '../electron/petChat.cjs';

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-memory-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function create(dir) {
  const quick = new local.QuickCompanion({ state: () => ({ companion: { phase: 'idle' } }) });
  quick.memory = new memory.PetMemory(dir);
  return quick;
}
test('only deliberate local notes and preferred names survive restart, per character', t => {
  const dir = temp(t);
  const pet = create(dir);
  const say = text => pet.respond(text, 'asumi');
  assert.match(say('你是谁').text, /锦明日海/);
  assert.match(say('你喜欢吃什么').text, /肉包/);
  assert.match(say('雪景四季是谁').text, /雪景四季/);
  assert.equal(say('我今天去了花店'), null);
  assert.equal(fs.existsSync(pet.memory.file), false);
  say('以后叫我阿遥');
  say('记住我喜欢钢琴曲');
  say('提醒我2分钟后买花');
  const other = create(dir);
  assert.equal(other.reminders.length, 0);
  assert.deepEqual(other.memory.read('asumi'), { name: '阿遥', notes: ['我喜欢钢琴曲'] });
  assert.deepEqual(other.memory.read('other'), { name: '', notes: [] });
  assert.match(other.respond('我回来了', 'asumi').text, /阿遥.*钢琴曲/);
  if (process.platform !== 'win32') assert.equal(fs.statSync(pet.memory.file).mode & 0o777, 0o600);
  assert.doesNotMatch(fs.readFileSync(pet.memory.file,'utf8'), /花店|买花|肉包/);
  other.respond('忘记我喜欢钢琴曲', 'asumi');
  other.respond('忘记称呼', 'asumi');
  assert.equal(fs.existsSync(pet.memory.file), false);
});

test('forgetting one character leaves the others alone, and a corrupt store is never overwritten', t => {
  const dir = temp(t);
  const store = new memory.PetMemory(dir);
  assert.ok(store.change('a', 'add', '密码12345'));
  assert.ok(store.change('a', 'add', 'x'.repeat(81)));
  assert.equal(store.change('a', 'add', 'test'), '');
  assert.ok(store.change('a', 'add', 'test'));
  store.change('b', 'name', '小雨');
  store.change('a', 'clear');
  assert.equal(new memory.PetMemory(dir).read('b').name, '小雨');
  fs.writeFileSync(store.file, 'broken');
  const failed = new memory.PetMemory(dir);
  assert.ok(failed.change('a', 'name', '小锦'));
  assert.equal(fs.readFileSync(store.file, 'utf8'), 'broken');
});

test('persona stays separate from opt-in memory and single-use data does not enter automatic history', async () => {
  const calls = [];
  const session = new chat.ChatSession(() => {}, async (_, messages, signal, receive) => {
    calls.push(messages); receive('好呀');
  });
  const ask = data => session.send({ text:'你好', provider:'codex', context:true }, 'Asumi', null, memory.persona('asumi', 'Asumi', data));
  await ask();
  await ask({ name:'阿遥', notes:['钢琴曲'] });
  await ask();
  assert.match(calls[0][0].content, /锦明日海.*雪景四季/);
  assert.doesNotMatch(JSON.stringify(calls[0]), /阿遥/);
  assert.match(calls[1][0].content, /阿遥.*钢琴曲/);
  assert.doesNotMatch(JSON.stringify(calls[2]), /阿遥|钢琴曲/);
  assert.doesNotMatch(memory.persona('other', 'Other'), /锦明日海|雪景四季/);
});

test('Shiki uses Asumi’s streaming identity and keeps separate opt-in notes', t => {
  const pet = create(temp(t));
  pet.respond('以后叫我阿遥', 'asumi');
  assert.match(pet.respond('你是谁', 'shiki').text, /学长.*雪景四季/);
  assert.match(pet.respond('你是明日海吗', 'shiki').text, /是我/);
  assert.match(pet.respond('你会写歌吗', 'shiki').text, /旋律/);
  assert.match(memory.persona('shiki', '雪景四季'), /锦明日海.*自称雪景四季/);
  pet.respond('记住我喜欢电子乐', 'shiki');
  assert.deepEqual(pet.memory.read('asumi'), { name: '阿遥', notes: [] });
  assert.deepEqual(pet.memory.read('shiki'), { name: '', notes: ['我喜欢电子乐'] });
});
