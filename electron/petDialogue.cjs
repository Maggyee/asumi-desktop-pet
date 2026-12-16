'use strict';
const { category, related, goal, conflictingNote } = require('./petRecall.cjs');
const { validNote } = require('./petMemory.cjs');

const rest = ['抱抱我', '一起听歌', '换个话题'];
const start = ['一起听歌', '猜拳', '今天有点累'];
const games = ['石头', '剪刀', '布'];
const tunes = ['雨夜钢琴', '晴天八音盒'];
const isShiki = id => id === 'shiki';
function answer(text, choices = start, gesture = 'nod', extra = {}) {
  return { text, choices, gesture, ...extra };
}
function welcome(id, book, c) {
  const who = book.name ? book.name + '，' : '';
  const project = book.notes.findLast(goal);
  if (c.phase === 'focus') return answer('我把耳机音量调低了。专注时间还在走，要查一下吗？', ['还剩多久', c.paused ? '继续专注' : '暂停专注', '抱抱我']);
  if (project) return answer(who + '上次你说「' + project + '」。最近进展怎么样？', ['有进展了', '卡住了', '换个话题'], 'nod', { project });
  const song = related(book.notes, '我喜欢什么音乐', 1)[0];
  if (song) return answer(who + '你说过「' + song + '」。' + (isShiki(id) ? '今天的点歌台开张啦！' : '要听听我写的小样吗？'));
  if (isShiki(id)) return answer(who + '这里是雪景四季！今天想听点什么呀？', start);
  if (id === 'asumi_school') return answer(who + '学生会的记录刚写完，总算松了口气。要一起听会儿歌吗？');
  if (id === 'asumi') return answer(who + '耳机分你一边，今天想聊点什么呀？');
  return answer(who + '今天过得怎么样？要玩一局猜拳吗？');
}

// Only the current local window has a conversational thread. No transcript is
// persisted or passed to the network providers. Suggestions are plain labels.
class Dialogue {
  constructor(random = Math.random) {
    this.random = random;
    this.reset();
  }
  reset() {
    this.last = null;
    this.game = null;
    this.turn = 0;
  }
  begin(id, book, c, opening) {
    this.reset();
    return this.last = opening || welcome(id, book, c);
  }
  recall(notes, query, offset = 0) {
    const matches = query === '*' ? [...notes].reverse() : related(notes, query, 20);
    const page = matches.slice(offset, offset + 2);
    if (!page.length) return offset ? answer('关于这个，我的小本子里就这些啦。要补上一句吗？') :
      answer('这件事我还没记准。你可以告诉我，想留下的话再点「记住这句」。', rest);
    const next = offset + page.length;
    const choices = next < matches.length ? ['还有呢'] : [];
    if (category(query) === '音乐') choices.push('一起听歌');
    choices.push('换个话题');
    return answer((offset ? '还有「' : '我记得你说过「') + page.join('」、「') + '」。', choices, 'nod',
      { recall: query, offset: next });
  }
  respond(t, id, book, c, edited, standard, question) {
    const prev = this.last;
    const streamer = isShiki(id);
    let reply;
    // Only resolve conversational replies. A generic yes never starts a
    // timer, writes a note, or triggers an external action.
    if (/^(好|好呀|好啊|可以|来吧|嗯|行|要|想)$/.test(t)) {
      if (prev?.choices?.[0] === '猜拳') t = '猜拳';
      else if (prev?.choices?.[0] === '击掌') t = '击掌';
      else if (prev?.choices?.[0] === '专注5分钟') return this.last = answer('好，准备好就点「专注5分钟」。', ['专注5分钟', '先歇一会']);
      else if (/歌|曲|听|旋律|耳机|小样|点歌/.test(prev?.text || '')) t = '一起听歌';
      else if (prev?.choices?.includes('抱抱我')) return this.last = answer('那就安静地抱一会儿吧。', ['一起听歌', '换个话题'], 'comfort');
      else t = '换个话题';
    }
    if (edited) {
      reply = { ...standard, choices: ['你记得什么', '换个话题'] };
    } else if (/^(?:查看记忆|你记得什么|你记住了什么|你还记得什么)$/.test(t) && book.notes.length) {
      reply = this.recall(book.notes, '*');
    } else if (t === '还有呢' && prev?.recall) {
      reply = this.recall(book.notes, prev.recall, prev.offset);
    } else if (/^(?:你还记得|你记得|还记得|你知道|记不记得|我之前说过|我上次说过|我(?:最)?(?:不?喜欢|爱|讨厌)(?:吃|听|喝|看|玩)?(?:什么|哪些|哪种)|我(?:最近)?在(?:做|学|练|忙|准备|干)什么|我的(?:目标|爱好|近况|习惯)(?:是?什么|呢|吗|$)|上次聊到哪)/.test(t) && !standard) {
      reply = this.recall(book.notes, t);
    } else if (/^(猜拳|来猜拳|玩一局|再来一局|石头剪刀布)$/.test(t)) {
      this.game = { hand: Math.floor(this.random() * 3), wins: this.game?.wins || 0, rounds: this.game?.rounds || 0 };
      reply = answer(streamer ? '直播间暂停点歌，猜拳开始！我已经出好了。' : '我把手藏在背后了。石头，剪刀……你出什么？', games, 'cheer');
    } else if (games.includes(t) && this.game?.hand != null) {
      const result = (this.game.hand - games.indexOf(t) + 3) % 3;
      this.game.rounds++;
      if (result === 1) this.game.wins++;
      const line = '我出' + games[this.game.hand] + '！' + ['平局，想到一块去了。', '你赢啦，说好要击掌的！', '这回我赢了，嘿嘿。'][result];
      this.game.hand = null;
      reply = answer(line + '你赢了 ' + this.game.wins + ' / ' + this.game.rounds + ' 局。', ['再来一局', '一起听歌', '换个话题'], result === 1 ? 'cheer' : 'nod');
    } else if (tunes.includes(t)) {
      reply = answer(t === tunes[0] ? '窗台的雨一滴一滴落下来，我就照着它写了这几小节。' :
        '这段有点像放学铃。最后两个音，我想让它们跳着回家。', [tunes[1 - tunes.indexOf(t)], '换个话题'], 'cheer', { tune: t });
    } else if (/^(一起听歌|听听看|想听|点歌|听歌|唱首歌|听小样|来一首|换一首|听听|我想听歌)$/.test(t)) {
      const music = related(book.notes, '我喜欢什么音乐', 1)[0];
      reply = answer((music ? '你说过「' + music + '」。' : '') + (streamer ? '雪景四季的试音时间！' : '我写了两段小样。') + '挑一段听听？', tunes, 'cheer');
    } else if (/^(有进展了|搞定了|我做到了|完成啦|我完成了|做完了|写完了|终于弄好了)$/.test(t)) {
      const done = prev?.project && '已完成 · ' + prev.project;
      reply = done && validNote(done) ?
        answer('「' + prev.project + '」有进展啦！如果已经收尾，我就把它标为完成，以后不再追问。', ['标为完成', '还在做', '击掌'], 'cheer',
          { completed: done, project: prev.project }) :
        answer('太好啦！来，击个掌！', ['击掌', '一起听歌', '猜拳'], 'cheer');
    } else if (t === '还在做') {
      reply = answer('好，不着急，慢慢来就好。', ['击掌', '一起听歌', '先歇一会'], 'cheer');
    } else if (/^(击掌|耶|好耶)$/.test(t)) {
      reply = answer('啪！心情都变好啦。', start, 'cheer');
    } else if (/^(卡住了|有点卡住了|帮我拆一下|不知道怎么开始|想拖延|陪我开始)$/.test(t)) {
      reply = answer('先试着做五分钟吧，哪怕只动一小块。要帮你计时吗？', ['专注5分钟', '先歇一会', '抱抱我'], 'comfort');
    } else if (/^(换个话题|你问我|聊聊天|聊聊|找个话题|陪我聊聊|好无聊|无聊|然后呢)$/.test(t)) {
      const topics = [
        answer('今天想听轻快一点的歌，还是安静一点的？', ['轻快的', '安静的', '猜拳']),
        answer('路过便利店只剩最后一个肉包了，要怎么分？', ['一人一半', '都给你', '换个话题']),
        answer('最近有什么特别想赶紧做完的事吗？', ['有点卡住了', '有进展了', '一起听歌']),
      ];
      reply = topics[this.turn++ % topics.length];
    } else if (['轻快的', '安静的'].includes(t)) {
      reply = answer(t === '安静的' ? '那先听段安静的钢琴，慢慢歇一会儿。' : '好呀，那就来段轻快一点的！', tunes, 'cheer');
    } else if (['一人一半', '都给你'].includes(t)) {
      reply = answer(t === '都给你' ? '真的？那……最里面馅多的那一口还是给你。' : '说好了。掰开的时候，小心热气呀。', ['换个话题', '猜拳'], 'cheer');
    } else if (/^(先歇一会|休息一下|缓一缓)$/.test(t)) {
      reply = answer('那我把椅子挪过来一点。咱们先听段安静的，还是就这样坐一会儿？', ['雨夜钢琴', '抱抱我', '换个话题'], 'comfort');
    } else if (/^(?:我|这|工作|刚|今天|有点|最近|又|现在|真的|太|好|感觉|快|心情|不想|好像|先).*(?:难过|累|委屈|压力|烦|慌|焦虑|不开心|低落|没精神|不顺|卡住|搞砸|没动力|想哭|歇一会|睡不着|想休息)/.test(t)) {
      reply = answer((book.name ? book.name + '，' : '') + (streamer ? '今天先不聊直播了。让我陪你一会儿吧。' : '先把手里的事放一放吧。想跟我说说发生了什么，还是要个抱抱？'), ['想说说', '抱抱我', '一起听歌'], 'comfort');
    } else if (/^(想说说|听我说|想聊聊|有件事想说)$/.test(t)) {
      reply = answer('嗯，我听着。今天哪一刻让你最不好受？', ['还是抱抱吧', '先歇一会'], 'comfort', { listening: true });
    } else if (t === '还是抱抱吧' || (t === '抱抱我' && prev?.listening)) {
      reply = answer('嗯。先抱一会儿。你不用一下子把事情都讲清楚。', ['一起听歌', '换个话题'], 'comfort');
    } else if (standard) {
      reply = { ...standard, choices: c.phase === 'focus' ? ['还剩多久', c.paused ? '继续专注' : '暂停专注', '结束专注'] :
        standard.gesture === 'comfort' ? ['想说说', '一起听歌', '先歇一会'] : /旋律|听过/.test(standard.text) ? ['听听看', '换个话题'] : start };
    } else if (/^(?:我|最近我|其实我|以后我)(?:最近|现在|已经|这几天|特别|很|最|一直|比较)?(?:喜欢|不喜欢|想学|爱吃|爱听|爱喝|讨厌|在做|在学|在练|正在|打算|准备|的目标是|习惯|每天|想做|想写|想完成|想练|计划).+/.test(t) && !question && validNote(t) && !/(?:吗|呢|什么|哪种|哪个|哪些)$/.test(t)) {
      const type = category(t);
      const found = book.notes.includes(t);
      const previous = conflictingNote(book.notes, t);
      if (found) reply = answer('这句我认得，在我的小本子里。');
      else if (previous) reply = answer('以前你说「' + previous + '」。要用这一句替换它吗？',
        ['更新这句', '不用记'], 'nod', { candidate: t, previous });
      else {
        const prompt = /不喜欢|讨厌/.test(t) ? '好，要把这个偏好记下来吗？' :
          type === '近况' ? '要把这件事记下来吗？下次见面我再问问进度。' :
          type === '音乐' ? '原来你爱听这样的曲子。要让我记着吗？' :
          '要我记到小本子里吗？这样下次聊起时就能想起来了。';
        reply = answer(prompt, ['记住这句', '不用记'], 'nod', { candidate: t });
      }
    } else if (prev?.listening && !/^(不用记|不想说)$/.test(t)) {
      reply = answer('听起来那一刻挺难熬的。你是想先缓一缓，还是一起找个能开始的地方？', ['先歇一会', '帮我拆一下', '抱抱我'], 'comfort');
    } else if (t === '不用记' || t === '不想说') {
      reply = answer('好，那我们就聊到这里。换件轻松的事吧。');
    }
    this.last = reply || null;
    return this.last;
  }
}
module.exports = { Dialogue, welcome, answer };
