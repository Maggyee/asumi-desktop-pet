'use strict';
const { Dialogue, answer } = require('./petDialogue.cjs');
const { PetMemory } = require('./petMemory.cjs');

// Only explicit phrases typed in the local composer reach these handlers.
// Never interpret model responses, hooks, or clipboard contents as commands.
function minutes(value) {
  if (/^\d+$/.test(value)) return Number(value);
  const digit = c => '零一二三四五六七八九'.indexOf(c === '两' ? '二' : c);
  if (value.length === 1 && value !== '十') return digit(value);
  const m = /^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/.exec(value);
  return m ? (m[1] ? digit(m[1]) : 1) * 10 + (m[2] ? digit(m[2]) : 0) : NaN;
}
const duration = '([0-9零一二两三四五六七八九十]+)\\s*(分钟|分|小时|秒)';
const remind = new RegExp('^' + duration + '(?:以|之)?后[，,]?\\s*提醒我?\\s*(.*)$');
const focus = new RegExp('^(?:开始|开启|陪我)?专注(?:计时)?\\s*(?:' + duration + ')?$');
function seconds(n, unit) {
  return minutes(n) * (unit === '小时' ? 3600 : unit === '秒' ? 1 : 60);
}
function lengthText(n) {
  return (n >= 60 ? Math.floor(n / 60) + ' 分钟' : '') + (n % 60 ? n % 60 + ' 秒' : '');
}

class QuickCompanion {
  constructor({ state, control, now = Date.now }) {
    this.state = state;
    this.control = control;
    this.now = now;
    this.memory = new PetMemory();
    this.reminders = [];
    this.last = new Map();
    this.dialogue = new Dialogue();
  }
  addReminder(text, seconds) {
    if (this.reminders.length >= 8) return false;
    this.reminders.push({ at: this.now() + seconds * 1000, text });
    return true;
  }
  waterReminder() { return this.reminders.find(item => item.text === '喝水'); }
  setWaterReminder(on) {
    const item = this.waterReminder();
    if (on && !item) this.addReminder('喝水', 600);
    if (!on && item) this.reminders.splice(this.reminders.indexOf(item), 1);
  }
  takeDue() {
    const next = this.next();
    if (next && next.at <= this.now()) {
      this.reminders.splice(this.reminders.indexOf(next), 1);
      return next.text;
    }
  }
  begin(id, opening) {
    this.character = id;
    return this.dialogue.begin(id, this.memory.read(id), this.state().companion, opening);
  }
  respond(input, id, hour = new Date().getHours()) {
    if (this.character !== id) this.begin(id);
    const t = input.normalize('NFKC').trim().replace(/[。.!！?？~～]+$/u, '').trim();
    const { candidate, previous, completed, project } = this.dialogue.last || {};
    if (t === '标为完成' && completed && project) {
      const error = this.memory.change(id, 'edit', completed, project);
      return this.dialogue.last = answer(error || '画上勾了！我把这页收好了。', ['击掌', '一起听歌'], error ? 'nod' : 'cheer');
    }
    if (t === '更新这句') {
      if (!previous || !candidate) return answer('先选好要修改的那一条吧。');
      const error = this.memory.change(id, 'edit', candidate, previous);
      return this.dialogue.last = answer(error || '改好了，以后就记这一句。', ['你记得什么', '换个话题']);
    }
    const confirm = /^(记住这句|记下来|好,记住吧|记住吧)$/.test(t);
    if (confirm || (candidate && /^(好呀|好啊|好|嗯)$/.test(t))) {
      if (!candidate) return answer('想记住哪一句？可以直接说「记住」加上内容。');
      if (previous) return answer('想把原来那一条改掉，请点「更新这句」。', ['更新这句', '不用记'], 'nod', { candidate, previous });
      if (!confirm) {
        return answer('要保存到本机，请点「记住这句」。', ['记住这句', '不用记'], 'nod', { candidate });
      }
      const error = this.memory.change(id, 'add', candidate);
      return this.dialogue.last = answer(error || '记下了。下次我们就从这里接着聊。', ['你记得什么', '换个话题']);
    }
    const before = this.memory.entries;
    const standard = this.command(t, id, hour);
    const edited = before !== this.memory.entries;
    return this.dialogue.respond(t, id, this.memory.read(id), this.state().companion, edited, standard, /[?？]$/.test(input.trim()));
  }
  command(t, id, hour) {
    const { name, notes } = this.memory.read(id);
    const shiki = id === 'shiki';
    const asumi = id === 'asumi' || id === 'asumi_school' || shiki;
    const address = name || (asumi ? '学长' : '');
    const prefix = address ? address + '，' : '';
    const { companion: c, focusMinutes } = this.state();
    const say = (text, gesture = 'nod') => ({ text, gesture });
    const choose = (kind, phrases, gesture) => {
      const i = ((this.last.get(kind) ?? -1) + 1) % phrases.length;
      this.last.set(kind, i);
      return say(prefix + phrases[i], gesture);
    };
    let m = /^(?:以后|今后)?(?:请)?叫我[ ]*([\p{L}\p{N}_·-]{1,12})$/u.exec(t);
    if (m) {
      const error = this.memory.change(id, 'name', m[1]);
      return say(error || '嗯，' + m[1] + '。下次见面也这样叫你。', 'cheer');
    }
    if (/^(?:忘掉|忘记|清除)(?:我的)?称呼$/.test(t)) {
      return say(this.memory.change(id, 'forgetName') || '好，我把称呼忘掉了。');
    }
    if (/^(?:(?:你还记得|你记得|还记得|你知道)?(?:我叫什么(?:名字)?|我的名字|我是谁)(?:吗)?|你还记得我吗)$/.test(t)) return say(name ? '当然记得，' + name + '！' : '你想让我怎么称呼你？说「叫我」再加上名字就好。');
    m = /^(?:请|帮我)?记住[,:，： ]*(.+)$/.exec(t);
    if (m) return say(this.memory.change(id, 'add', m[1]) || '写进我的小本子了。下次见面也记得哦。');
    m = /^(?:忘记|忘掉|删除记忆)[,:，： ]*(.+)$/.exec(t);
    if (m) return say(this.memory.change(id, 'remove', m[1]) || '嗯，这一条我已经划掉了。');
    if (/^(?:查看记忆|你记得什么|你记住了什么|你还记得什么)$/.test(t))
      return say(notes.length ? '我记了 ' + notes.length + ' 条。最近一条是「' + notes.at(-1) + '」。' :
        name ? '我记得要叫你' + name + '。' : '小本子还是空的。试试说「记住我喜欢钢琴曲」。');
    if (shiki) {
      if (/^(你是谁|自我介绍|介绍一下自己|你叫什么|四季|雪景四季|雪景四季是谁|你是雪景四季吗|直播|你会直播吗)$/.test(t))
        return say(prefix + '这里是雪景四季！今天想听哪首歌？', 'cheer');
      if (/^(明日海|小锦|你是(锦)?明日海吗)$/.test(t))
        return say('嗯，是我。戴上这副耳机，就轮到雪景四季出场啦！');
    }
    if (asumi) {
      if (/^(你是谁|自我介绍|介绍一下自己|你叫什么|明日海|小锦)$/.test(t))
        return say(prefix + '我是锦明日海，学生会的书记。那个……写歌的事，你也想听吗？');
      if (/^(你喜欢吃什么|你爱吃什么|吃什么|肉包|我饿了)$/.test(t))
        return say('刚蒸好的肉包！啊……说得太快了。' + address + '也来一个吗？', 'cheer');
      if (/^(雪景四季|雪景四季是谁|你是雪景四季吗|直播|你会直播吗)$/.test(t))
        return say('晚上好，这里是雪景四季！……咦，' + address + '什么时候开始听的？', 'cheer');
      if (/^(音乐|作曲|写歌|你会写歌吗|你喜欢什么|你在做什么|你在干嘛|miasup|whitetip)$/i.test(t))
        return choose('music', ['刚才那段旋律，我想把最后一个音稍微留长一点。要听听看吗？', '写歌的时候我叫 miasuP。说起来，你听过《Whitetip》吗？'], 'cheer');
      if (/^(我回来了|我回来啦|早安|早上好|晚上好|你好|嗨|在吗)$/.test(t)) {
        const favorite = notes.findLast(x => /^我(?:最)?喜欢.{1,16}$/.test(x));
        const welcome = t.startsWith('我回来') ? '欢迎回来。' : hour < 6 || hour >= 23 ? '这么晚了，还醒着呀。' : hour < 11 ? '早呀。' : '嗯，我在。';
        return choose('greet', [welcome + (favorite ? '你上次说喜欢' + favorite.replace(/^我(?:最)?喜欢/, '') + '，还想接着聊吗？' : shiki ? '我在试音，能听清吗？' : '我在整理学生会的记录，刚好写到你这里。'),
          welcome + '耳机分你一边吧。今天的曲子很安静。'], 'cheer');
      }
      if (/^(鼓励我|给我加油|夸夸我|加油)$/.test(t))
        return choose('encourage', ['慢慢来就好，先搞定眼前这一小步，我陪着你呢。', '咳咳……这里是雪景四季，今天只为你一个人加油！'], 'cheer');
      if (/^(抱抱我?|安慰我|我有点累|好累|我好累|我累了)$/.test(t))
        return choose('comfort', ['歇一会儿吧，辛苦了。', '今天辛苦啦，要是有热乎乎的肉包就好了……分你一半。'], 'comfort');
    }
    const request = t.replace(/^(?:请|麻烦)?(?:帮我)?/, '').replace(/^半(?:个)?小时/, '30分钟');
    m = remind.exec(request) || /^提醒我\s*([0-9零一二两三四五六七八九十]+)\s*(分钟|分|小时|秒)后\s*(.*)$/.exec(request);
    if (m) {
      const sec = seconds(m[1], m[2]);
      if (!(sec >= 1 && sec <= 86400) || !m[3] || [...m[3]].length > 40)
        return say('试试「10 分钟后提醒我喝水」。时间限一天内，事项最多 40 个字。');
      if (!this.addReminder(m[3], sec)) return say('已有 8 条提醒了。可以先说「取消上条提醒」。');
      return say('好，' + lengthText(sec) + '后提醒你' + m[3] + '。');
    }
    if (/^(?:取消|删除)(?:上条|上一条|最近的)?提醒$/.test(t)) {
      const item = this.reminders.pop();
      return say(item ? '已取消「' + item.text + '」。' : '没有待办提醒。');
    }
    if (/^(查看提醒|有哪些提醒|我的提醒)$/.test(t)) {
      const next = this.next();
      return say(next ? '还有 ' + this.reminders.length + ' 条。下一条「' + next.text + '」将在' +
        lengthText(Math.max(1, Math.ceil((next.at - this.now()) / 1000))) + '后提醒。' : '没有待办提醒。');
    }
    m = focus.exec(request.replace(/半(?:个)?小时$/, '30分钟').replace(/^(.+?(?:分钟|小时))专注$/, '专注$1'));
    if (m) {
      const n = m[1] ? seconds(m[1], m[2]) / 60 : focusMinutes;
      if (!Number.isInteger(n) || n < 1 || n > 180) return say('专注时长可以选 1 到 180 个整分钟。');
      if (c.phase !== 'idle') return say('已经在计时啦，说「还剩多久」可以查看时间。');
      if (c.hold) return say(c.hold + '，请先恢复陪伴。');
      this.control('start', n);
      return say(prefix + '这 ' + n + ' 分钟我陪你。先做好手上这一件。');
    }
    const command = /^(暂停|继续|恢复|结束|停止|取消)(专注|计时)$/.exec(t);
    if (command || /^(还剩多久|还有多久|专注进度)$/.test(t)) {
      if (c.phase === 'idle') return say('现在没有计时。试试说「专注 25 分钟」。');
      if (!command) return say((c.phase === 'focus' ? '专注' : '休息') + (c.paused || c.hold ? '已暂停，' : '') + '还剩 ' + lengthText(c.seconds) + '。');
      const op = command[1] === '暂停' ? 'pause' : /^(继续|恢复)$/.test(command[1]) ? 'resume' : 'stop';
      if (op === 'resume' && c.hold) return say(c.hold + '，请先恢复陪伴。');
      this.control(op);
      return say({ pause: '计时暂停了，先歇一下吧。', resume: '继续计时，我在这儿。', stop: '计时结束。辛苦啦！' }[op]);
    }
    if (/^(我|今天|我今天)?(有点|好|很|太|特别|真的)?(累|疲惫|难过|烦|不开心|想休息|没精神)(啊|了|呀|啦)?$|^(抱抱|抱抱我|安慰我)$/.test(t))
      return choose('rest', [hour >= 23 || hour < 6 ? '这么晚还在忙呀。今天就到这里，好吗？' : '肩膀放松一点。想歇一会儿的话，我陪你。', '给你一个抱抱。剩下的事，等喘口气再说吧。'], 'comfort');
    if (/^(我做到了|我完成了|搞定了|完成啦)$/.test(t))
      return say(prefix + '太棒了！这一下值得庆祝。来，击个掌！', 'cheer');
    if (/^(鼓励我|给我加油|夸夸我|加油)$/.test(t))
      return choose('cheer', [c.rounds ? '今天已经完成了 ' + c.rounds + ' 轮专注，辛苦啦！' : '愿意开始就很棒。先做五分钟，我给你加油！', '一点点进展也算数。来，击个掌！'], 'cheer');
    if (/^(你好|嗨|在吗|早|早安|早上好|晚上好|我回来啦|我回来了|晚安|谢谢|谢谢你)$/.test(t)) {
      if (t === '晚安') return say(prefix + '晚安，早点休息呀，明天见。', 'comfort');
      if (t.startsWith('谢谢')) return say(prefix + '不用客气。能帮上忙我也很开心。', 'cheer');
      return choose('hi', [t.startsWith('我回来') ? '欢迎回来！今天过得怎么样？' : hour < 6 || hour >= 23 ? '还没睡呀，我陪你一会儿。' :
        hour < 11 ? '早呀！今天想先做哪件事？' : '我在。要一起专注一会儿吗？', '在呢。想听句鼓励，还是要个抱抱？'], 'cheer');
    }
    return null;
  }
  next() {
    return this.reminders.reduce((a, b) => !a || b.at < a.at ? b : a, null);
  }
}
function quickPosition(pet, area, width, height) {
  const clamp = (n, low, high) => Math.round(Math.max(low, Math.min(n, high)));
  const bottom = pet.y + pet.h;
  const below = bottom + height + 16 <= area.y + area.height;
  const left = pet.x > area.x + (area.width - pet.w) / 2;
  const x = below ? pet.x + (pet.w - width) / 2 : left ? pet.x - width - 8 : pet.x + pet.w + 8;
  return {
    x: clamp(x, area.x + 6, area.x + area.width - width - 6),
    y: clamp(below ? bottom + 6 : bottom - height, area.y + 6, area.y + area.height - height - 6),
  };
}
module.exports = { QuickCompanion, quickPosition };
