'use strict';

// Classification is computed at read time, so old notebooks and edits use
// exactly the same index. There are at most 20 notes per character.
const goal = text => !text.startsWith('已完成 · ') &&
  /我(?:最近|这几天|现在)?(?:正在|准备|在做|在学|在练|打算|想学|想做|想写|想完成|想练|计划|的目标是)|项目进度|复习|备考/.test(text);
const negative = /不喜欢|讨厌|不爱|不能吃|忌口/;
const preference = /喜欢|爱吃|爱听|最爱|爱喝|爱看|爱玩|偏爱|爱好/;
const drink = /喝|饮料|饮品|奶茶|咖啡|果汁|可乐|汽水|茶饮|牛奶|红茶|绿茶|乌龙茶/;
const subjects = [
  ['音乐', /音乐|听歌|喜欢听|爱听|听什么|什么歌|曲子|钢琴|吉他|旋律|作曲|摇滚|民谣|古典|爵士|电子乐|轻音|纯音|歌手|歌单|唱歌|乐队|乐器|编曲|小提琴|大提琴|歌曲|八音盒|[a-z]?pop\b/i],
  ['饮食', /吃|喝|口味|食物|美食|饮料|饮品|奶茶|咖啡|甜点|甜品|面包|肉包|米饭|辣|草莓|抹茶|冰淇淋|可乐|火锅|烤肉|蛋糕|面条|巧克力|蛋挞|水果|苹果|西瓜|寿司|饺子|披萨|拉面|忌口/],
  ['颜色', /颜色|色调|[红橙黄绿青蓝紫白黑灰粉棕]色/],
  ['游戏', /游戏|手游|单机|网游|音游|电竞|主机游戏/],
  ['日常', /习惯|睡|早起|起床|晚上|每天|周末|早上|作息|生日|跑步|运动/],
  ['近况', /最近|这几天|正在|准备|项目|考试|在做|计划|在学|练习|论文|复习|目标|开发|明天|打算|进度|工作|打工|上课|学校/],
  ['兴趣', /喜欢|爱好|讨厌|最爱|电影|小说|漫画|动画|读书|画画/],
];
function category(text) {
  if (text.startsWith('已完成 · ')) return '已完成';
  if (goal(text)) return '近况';
  if (drink.test(text)) return '饮食';
  return subjects.find(([, re]) => re.test(text))?.[0] || '其他';
}
function terms(text) {
  const clean = text.toLowerCase().replace(/(?:你还记得|我说过|记不记得|我最近|我最|最喜欢|喜欢|什么|哪种|哪个|哪些|怎么|记得|我的|你知道|以前|告诉过你|还记着)/g, ' ');
  const tokens = new Set(clean.match(/[a-z0-9]+/g));
  for (const word of clean.match(/\p{Script=Han}+/gu) || []) {
    for (let i = 1; i < word.length; i++) tokens.add(word.slice(i - 1, i + 1));
  }
  return tokens;
}

function related(notes, query, limit = 3) {
  const key = terms(query);
  const topic = /在忙|近况|忙什么|最近在|上次聊/.test(query) ? '近况' : category(query);
  const dislike = negative.test(query);
  const wantsPreference = dislike || preference.test(query);
  const generic = /^(?:你还记得|你记得|还记得|你知道|记不记得)?(?:我(?:最)?(?:不?喜欢|讨厌|最爱)|我的?爱好是?)什么(?:吗|呢)?$/.test(query);
  const scored = [];
  notes.forEach((text, index) => {
    if (wantsPreference && (dislike !== negative.test(text) || (!dislike && !preference.test(text)))) return;
    const type = category(text);
    if (topic === '近况' && type === '已完成') return;
    if (topic === '饮食' && (drink.test(query) && !drink.test(text) ||
        /吃|食物|美食/.test(query) && drink.test(text) && !/吃/.test(text))) return;
    const entries = terms(text);
    let score = generic ? 1 : 0;
    for (const token of key) if (entries.has(token)) score += 4;
    if (topic !== '其他' && topic !== '兴趣' && type === topic) score += 3;
    if (score) scored.push({ text, score, index });
  });
  return scored.sort((a, b) => b.score - a.score || b.index - a.index)
    .slice(0, limit).map(item => item.text);
}

// A possible change of taste is only suggested for a single, exact
// opposite. A second favourite is not grounds to replace the first one.
function conflictingNote(notes, candidate) {
  const parse = text => /^我(?:现在|最近|已经|最)?(不?喜欢)(.+?)了?$/.exec(text);
  const proposed = parse(candidate);
  if (!proposed) return;
  const matches = notes.filter(note => {
    const old = parse(note);
    return old && old[1] !== proposed[1] && old[2] === proposed[2];
  });
  if (matches.length === 1) return matches[0];
}

// Only send an exact subset chosen for this turn. Editing or deleting a note
// between preview and submit invalidates the selection instead of substituting it.
function selectedMemory(book, selection) {
  if (!book || !selection || !Array.isArray(selection.notes)) return;
  const name = book.name && selection.name === book.name ? book.name : '';
  const notes = book.notes.filter(note => selection.notes.includes(note));
  if (notes.length !== selection.notes.length || (selection.name && !name)) return;
  return name || notes.length ? { name, notes } : undefined;
}

module.exports = { category, related, selectedMemory, goal, conflictingNote };
