import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { PetMemory, persona } from '../electron/petMemory.cjs';
import { QuickCompanion } from '../electron/petQuick.cjs';
import { selectedMemory, related } from '../electron/petRecall.cjs';
import { Moments } from '../electron/petMoments.cjs';
import { ChatSession } from '../electron/petChat.cjs';
import { preferences } from '../electron/petPreferences.cjs';
import { ChatMotion, applyTuneMotion } from '../src/engine/petCompanion.ts';
import { PetInteraction } from '../src/engine/petInteraction.ts';
import { createDefaultParams } from '../src/types/live2d.ts';

function setup(dir) {
  const actions = [];
  const state = { focusMinutes: 25, companion: { phase: 'idle', rounds: 0 } };
  const pet = new QuickCompanion({ state: () => state, control: (...args) => actions.push(args) });
  pet.memory = new PetMemory(dir);
  return { pet, say: text => pet.respond(text, 'asumi'), book: () => pet.memory.read('asumi'), actions };
}

test('a suggestion needs express consent within the current local conversation', () => {
  const { pet, say, book } = setup();
  assert.deepEqual(say('我喜欢钢琴曲').choices, ['记住这句', '不用记']);
  say('嗯');
  assert.deepEqual(book().notes, []);
  say('不用记');
  say('记住这句');
  assert.deepEqual(book().notes, []);
  say('我最喜欢蓝色');
  pet.begin('asumi');
  say('记住这句');
  assert.deepEqual(book().notes, []);
  assert.equal(say('我喜欢钢琴曲？')?.candidate, undefined);
  assert.equal(say('我喜欢的密码是12345')?.candidate, undefined);
  say('我准备参加考试');
  pet.respond('记住这句', 'shiki');
  assert.deepEqual(book().notes, []);
  assert.deepEqual(pet.memory.read('shiki').notes, []);
});

test('a current goal survives restart, works across outfits and offers a functional follow-up', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-notes-'));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  const { say } = setup(dir);
  say('叫我阿遥');
  assert.ok(say('我最近在练钢琴').candidate);
  assert.equal(fs.readFileSync(path.join(dir, 'pet-memory.json'), 'utf8').includes('钢琴'), false);
  say('记住这句');
  say('记住我喜欢草莓');
  assert.match(say('我最近在做什么？').text, /练钢琴/);
  const { pet, actions } = setup(dir);
  const opening = pet.begin('asumi_school');
  assert.match(opening.text, /阿遥.*练钢琴/);
  assert.ok(opening.choices.includes('卡住了'));
  assert.ok(pet.respond('卡住了', 'asumi_school').choices.includes('专注5分钟'));
  pet.respond('好', 'asumi_school');
  assert.deepEqual(actions, []);
  pet.respond('专注5分钟', 'asumi_school');
  assert.deepEqual(actions, [['start', 5]]);
  assert.doesNotMatch(pet.begin('shiki').text, /阿遥|钢琴/);
});

test('recall separates music, food, drinks, colours and negative preferences', () => {
  const { say } = setup();
  const items = ['我喜欢钢琴曲', '我喜欢草莓', '我喜欢喝咖啡', '我喜欢蓝色', '我不喜欢摇滚', '我喜欢玩游戏'];
  for (const x of items) say('记住' + x);
  for (const [i, query] of ['你还记得我喜欢什么音乐吗', '我喜欢吃什么', '我喜欢喝什么', '我喜欢什么颜色', '我不喜欢什么音乐', '我喜欢什么游戏'].entries()) {
    assert.deepEqual(related(items, query), [items[i]]);
    assert.ok(say(query).text.includes(items[i]));
  }
  assert.match(say('我喜欢听什么').text, /钢琴/);
  assert.doesNotMatch(say('我喜欢什么电影').text, /蓝色|钢琴|草莓/);
  const first = say('你还记得什么');
  assert.ok(first.choices.includes('还有呢'));
  const all = first.text + say('还有呢').text + say('还有呢').text;
  for (const item of items) assert.ok(all.includes(item));
});

test('a changed preference asks before replacing, invalid and stale edits keep existing notes', () => {
  const { book, pet, say } = setup();
  say('记住我喜欢钢琴曲');
  assert.ok(say('我现在不喜欢钢琴曲了').choices.includes('更新这句'));
  say('嗯');
  say('不用记');
  assert.deepEqual(book().notes, ['我喜欢钢琴曲']);
  say('我现在不喜欢钢琴曲了');
  say('更新这句');
  assert.deepEqual(book().notes, ['我现在不喜欢钢琴曲了']);
  assert.doesNotMatch(say('我喜欢什么音乐').text, /钢琴/);
  const before = book();
  assert.ok(pet.memory.change('asumi', 'edit', '验证码 123', before.notes[0]));
  assert.ok(pet.memory.change('asumi', 'edit', '我喜欢吉他', '我喜欢钢琴曲'));
  assert.deepEqual(book(), before);
  assert.equal(pet.memory.change('asumi_school', 'edit', '我喜欢吉他', before.notes[0]), '');
  assert.match(say('我爱听什么').text, /吉他/);
});

test('a selected subset cannot be replaced with modified notes or an unselected name', () => {
  const book = { name: '阿遥', notes: ['钢琴', '看海'] };
  const pick = { name: '', notes: ['钢琴'] };
  assert.deepEqual(selectedMemory(book, pick), pick);
  assert.deepEqual(selectedMemory(book, { name: book.name, notes: [] }), { name: book.name, notes: [] });
  assert.equal(selectedMemory(book, { name: '小青', notes: [] }), undefined);
  assert.equal(selectedMemory(book, { name: '', notes: [] }), undefined);
  assert.equal(selectedMemory(book, { notes: ['钢琴', '不存在'] }), undefined);
  assert.equal(selectedMemory({ ...book, notes: ['吉他', '看海'] }, pick), undefined);
});

test('one-turn memory and any echo stay out of follow-up requests with history enabled', async () => {
  const calls = [];
  const chat = new ChatSession(() => {}, async (_, messages, signal, receive) => {
    calls.push(messages);
    receive(calls.length === 2 ? '你说过你喜欢钢琴曲' : '你好');
  });
  const send = (text, selected) => chat.send({ provider: 'codex', context: true, text, privateTurn: !!selected },
    '明日海', null, persona('asumi', '明日海', selected));
  await send('早上好');
  await send('我喜欢什么音乐', { name: '', notes: ['钢琴曲'] });
  await send('换个话题');
  assert.match(calls[1][0].content, /钢琴曲/);
  assert.match(JSON.stringify(calls[2]), /早上好/);
  assert.doesNotMatch(JSON.stringify(calls[2]), /钢琴曲|我喜欢什么音乐/);
});

test('touch invitations are throttled, one-use, temporary and bound to their character', () => {
  const moments = new Moments();
  assert.equal(moments.touch('asumi', 'body', 0, 1), undefined);
  const first = moments.touch('asumi', 'left', 0, 1);
  assert.equal(moments.touch('asumi', 'hair', 8000, 1), undefined);
  const { pet, say } = setup();
  assert.equal(pet.begin('asumi', moments.take('asumi', 8900)), first);
  assert.deepEqual(say('好呀').choices, ['石头', '剪刀', '布']);
  assert.equal(moments.take('asumi', 8910), undefined);
  moments.touch('asumi', 'stroke', 12000, 1);
  assert.equal(moments.take('shiki', 13000), undefined);
  moments.touch('shiki', 'hair', 25000, 1);
  assert.equal(moments.take('shiki', 115001), undefined);
  for (const id of ['asumi', 'asumi_school', 'shiki']) {
    const m = new Moments();
    for (let i = 0; i < 4; i++) {
      const h = m.touch(id, 'hair', i * 12000, 15);
      assert.ok(h?.text && !/这个节奏|播放键|拍子不错/.test(h.text));
    }
  }
});

test('ambient invitations default to off and require an uninterrupted interval after busy time', () => {
  const m = new Moments();
  assert.equal(preferences().conversationMinutes, 0);
  assert.equal(preferences({ conversationMinutes: 1 }).conversationMinutes, 0);
  assert.equal(preferences({ touchLines: false }).touchLines, false);
  const tick = (min, busy, minutes = 15) => m.tick(min * 60000, 'asumi', minutes, busy, '夜深', 0);
  assert.equal(tick(0, false), undefined);
  assert.equal(tick(15, true), undefined);
  assert.equal(tick(29, false), undefined);
  assert.match(tick(30, false).text, /休息/);
  assert.equal(tick(45, false, 0), undefined);
  assert.equal(tick(100, false, 0), undefined);
});

test('guessing preselects a hand, scores only once per round and resets on close', () => {
  const { pet, say } = setup();
  let randomCalls = 0;
  pet.dialogue.random = () => { randomCalls++; return 0; };
  say('猜拳');
  assert.equal(randomCalls, 1);
  assert.match(say('布').text, /你赢了 1 \/ 1/);
  assert.equal(say('布'), null);
  say('再来一局');
  assert.match(say('剪刀').text, /你赢了 1 \/ 2/);
  pet.begin('asumi');
  say('猜拳');
  assert.match(say('石头').text, /平局.*0 \/ 1/);
  assert.equal(randomCalls, 3);
  assert.ok(say('一起听歌').choices.includes('雨夜钢琴'));
  assert.equal(say('雨夜钢琴').tune, '雨夜钢琴');
});

test('opposite cheek taps lean in opposite directions without taking the tracked face', () => {
  const tap = side => {
    const p = createDefaultParams();
    const m = new PetInteraction();
    m.down(1, 3, 5, side, 10);
    m.up(1, side, 50, false);
    m.apply(p, 300, false, false, 1);
    return p;
  };
  const a = tap('left'), b = tap('right');
  assert.ok(a.ParamBodyAngleZ * b.ParamBodyAngleZ < 0);
  assert.ok(a.ParamArmR > b.ParamArmR && b.ParamArmL > a.ParamArmL);
  for (const k of ['ParamAngleY', 'ParamAngleX', 'ParamEyeLOpen', 'ParamBrowLY', 'ParamMouthForm'])
    assert.equal(a[k], createDefaultParams()[k]);
});

test('sway follows the preview clock, settles and preserves face tracking', () => {
  for (const beat of [0.235, 0.37]) {
    const pose = age => {
      const p = createDefaultParams();
      applyTuneMotion(p, age, beat, false);
      return p;
    };
    assert.ok(pose(3 * beat).ParamBodyAngleZ * pose(5 * beat).ParamBodyAngleZ < 0);
    assert.equal(pose(beat).ParamAngleZ, 0);
    assert.deepEqual(pose(15 * beat + 1.6), createDefaultParams());
  }
  const motion = new ChatMotion();
  function pose(turn) {
    const p = createDefaultParams();
    motion.apply(p, 'reply', 2, .4, true, true, 'cheer', turn);
    return p;
  }
  const peak = pose(1).ParamArmR;
  for (let n = 0; n < 6; n++) pose(1);
  assert.equal(pose(1).ParamArmR, 0);
  assert.ok(peak > 0);
  assert.equal(pose(2).ParamArmR, peak);
});

test('only explicit completion archives a goal and keeps the original text in the notebook', () => {
  const { pet, say, book } = setup();
  say('记住我最近在做游戏');
  pet.begin('asumi');
  say('有进展了');
  say('还在做');
  assert.match(pet.begin('asumi').text, /在做游戏/);
  assert.ok(say('做完了').choices.includes('标为完成'));
  say('标为完成');
  assert.doesNotMatch(pet.begin('asumi').text, /在做游戏/);
  assert.doesNotMatch(say('我最近在做什么').text, /在做游戏/);
  assert.deepEqual(book().notes, ['已完成 · 我最近在做游戏']);
});
