'use strict';
const { answer } = require('./petDialogue.cjs');

// Keep just the last invitation briefly, so opening chat can pick up the
// question. No ambient recording, remote calls or timed disk writes.
class Moments {
  constructor() {
    this.index = new Map();
    this.nextTouch = 0;
    this.nextTopic = Infinity;
  }
  later(now, minutes) {
    this.nextTopic = minutes ? now + minutes * 60000 : Infinity;
  }
  take(id, now) {
    const pending = this.pending;
    this.pending = null;
    if (pending?.id === id && now < pending.until) return pending.line;
  }
  pick(id, now, kind, options) {
    const key = id + '/' + kind;
    const i = this.index.get(key) || 0;
    this.index.set(key, (i + 1) % options.length);
    const line = options[i % options.length];
    this.pending = { id, line, until: now + 90000 };
    return line;
  }
  touch(id, zone, now, bond) {
    if (now < this.nextTouch || !['hair', 'left', 'right', 'stroke'].includes(zone)) return;
    this.nextTouch = now + 11000;
    const hair = zone === 'hair' || zone === 'stroke';
    let lines;
    if (id === 'shiki') {
      lines = hair ? [
        answer('喂喂，耳机要被你蹭歪啦！', ['一起听歌', '抱抱我'], 'comfort'),
        answer(bond >= 10 ? '哼哼，摸头也是要排队的哦。' : '手法还挺熟练嘛，勉强给你摸一下。', ['抱抱我', '猜拳'], 'comfort'),
        answer('嗯～心情变好了！', ['听听看', '换个话题'], 'cheer'),
        answer('好啦，别把我的羽毛发饰弄乱了。', ['换个话题', '一起听歌'], 'comfort'),
      ] : [
        answer('喂！偷袭犯规啦！', ['猜拳', '换个话题'], 'cheer'),
        answer('戳坏了可要赔我两个肉包哦。', ['一起听歌', '猜拳'], 'cheer'),
        answer('哈哈好痒，别戳啦！', ['击掌', '抱抱我'], 'cheer'),
        answer('哼，小心我反击哦！', ['猜拳', '换个话题'], 'cheer'),
      ];
    } else if (id === 'asumi_school') {
      lines = hair ? [
        answer('呀，猫耳歪掉了……帮我扶一下嘛。', ['一起听歌', '抱抱我'], 'comfort'),
        answer(bond >= 10 ? '……真拿你没办法，就摸一小会儿哦。' : '轻一点啦，刘海会乱掉的。', ['抱抱我', '猜拳'], 'comfort'),
        answer('唔……被这样摸头，会犯困的。', ['听听看', '换个话题'], 'comfort'),
        answer('别老揉猫耳啦，那是耳机不是真的耳朵。', ['换个话题', '抱抱我'], 'cheer'),
      ] : [
        answer('唔哇！别突然戳脸呀……', ['猜拳', '换个话题'], 'cheer'),
        answer('干嘛一直戳，我又不是软糖。', ['一起听歌', '猜拳'], 'cheer'),
        answer('好痒啦，快停手～', ['击掌', '抱抱我'], 'cheer'),
        answer('喂，在学校这样会被看到的啦。', ['抱抱我', '换个话题'], 'comfort'),
      ];
    } else {
      lines = hair ? [
        answer('嗯……挺舒服的。', ['一起听歌', '抱抱我'], 'comfort'),
        answer(bond >= 10 ? '……再多摸一会儿也可以哦。' : '轻一点呀，头发要揉乱了。', ['抱抱我', '猜拳'], 'comfort'),
        answer('唔，手好暖和。', ['听听看', '换个话题'], 'comfort'),
        answer('好啦好啦，别一直揉头顶嘛。', ['换个话题', '抱抱我'], 'cheer'),
      ] : [
        answer('哇，突然戳过来干嘛啦……', ['猜拳', '换个话题'], 'cheer'),
        answer('脸颊软吗？不准一直捏哦。', ['一起听歌', '猜拳'], 'cheer'),
        answer('好痒呀，别闹啦。', ['击掌', '抱抱我'], 'cheer'),
        answer('唔……再戳我就躲开了哦。', ['猜拳', '换个话题'], 'cheer'),
      ];
    }
    return this.pick(id, now, hair ? 'hair' : 'cheek', lines);
  }
  tick(now, id, minutes, busy, period, rounds) {
    if (this.minutes !== minutes || busy || !minutes) {
      this.minutes = minutes;
      this.later(now, minutes);
      return;
    }
    if (now < this.nextTopic) return;
    this.later(now, minutes);
    return this.pick(id, now, 'idle', [
      answer(period === '夜深' ? '这么晚啦，早点休息吧，别熬太久。' : id === 'shiki' ?
        '有点安静呀，要不要放首歌听？' : '忙了一阵了吧，歇口气看看远处？', ['雨夜钢琴', '晴天八音盒']),
      answer(rounds ? '刚才专注辛苦啦，伸个懒腰吧。' : '一直盯屏幕眼睛会酸的，偶尔也歇一下嘛。', ['猜拳', '换个话题'], 'cheer'),
      answer('突然好想吃热乎乎的肉包呀……', ['有进展了', '卡住了', '换个话题']),
    ]);
  }
}
module.exports = { Moments };
