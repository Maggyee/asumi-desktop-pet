'use strict';

// Hooks report only fixed transitions and an opaque per-run identifier.
const names = { codex: 'Codex', agy: 'AGY' };
const markers = { codex: '🔵', agy: '🟣' };
const events = new Set(['think', 'tool', 'after', 'approval', 'background', 'stop', 'interrupt', 'error']);
const labels = {
  thinking: '正在思考', working: '正在处理', waiting: '等你确认',
  background: '后台任务进行中', done: '本轮结束', error: '需要检查', interrupted: '已中断', timeout: '状态已超时',
};
const priority = ['idle', 'done', 'interrupted', 'background', 'thinking', 'working', 'error', 'waiting'];
const higher = (a, b) => priority.indexOf(a) >= priority.indexOf(b) ? a : b;
const expiry = 10 * 60 * 1000;
const noticeMs = 4300;

function summary(job, now) {
  const seconds = Math.round((now - job.start) / 1000);
  const elapsed = seconds < 60 ? seconds + ' 秒' : Math.floor(seconds / 60) + ' 分 ' + seconds % 60 + ' 秒';
  return [
    seconds > 0 && '用时 ' + elapsed,
    job.count > 0 && '调用工具 ' + job.count + ' 次',
  ].filter(Boolean).join('，');
}

class WorkTracker {
  constructor(send) {
    this.send = send;
    this.jobs = new Map();
    this.notices = new Map();
    this.last = '';
    this.recent = new Map();
    this.ended = new Set();
    this.quiet = this.attention = false;
  }
  get needsAttention() {
    return this.last.startsWith('waiting') || this.last.startsWith('error');
  }
  display(quiet, attention, now) {
    if (this.quiet && !quiet) {
      // Only replay the last terminal status of each source. Waiting is
      // derived from live jobs, so resolved approval prompts never return.
      for (const [source, result] of this.recent) {
        if (!result.deferred) continue;
        result.deferred = false;
        this.notices.set(source, { ...result, watched: true, until: now + 6500 });
      }
    }
    this.quiet = quiet;
    this.attention = attention;
    this.tick(now);
  }
  watch(source, enabled) {
    for (const job of this.jobs.values()) {
      if (job.source === source) job.watched = enabled;
    }
  }
  read(source) {
    const item = this.recent.get(source);
    if (item) item.unread = item.deferred = false;
  }
  dashboard(now) {
    return Object.entries(names).map(([source, name]) => {
      const jobs = [...this.jobs.values()].filter(j => j.source === source);
      const phase = jobs.reduce((a, j) => higher(a, j.phase === 'thinking' && now < j.hold ? 'working' : j.phase), 'idle');
      const recent = this.recent.get(source);
      return { source, name, count: jobs.length, status: labels[phase] || '空闲',
        watched: jobs.some(j => j.watched),
        recent: recent && { label: labels[recent.phase], summary: recent.summary,
          unread: recent.unread, at: recent.at } };
    });
  }
  finish(id, job, phase, now) {
    this.jobs.delete(id);
    if (phase !== 'timeout') this.ended.add(id);
    if (this.ended.size > 64) this.ended.delete(this.ended.values().next().value);
    if (phase !== 'done') this.incomplete = true;
    const result = { phase, summary: summary(job, now), watched: !!job.watched,
      unread: true, deferred: this.quiet, at: Date.now() };
    this.recent.set(job.source, result);
    if (phase !== 'timeout') this.notices.set(job.source, { ...result, until: now + noticeMs });

  }
  clear() {
    this.jobs.clear();
    this.recent.clear();
    this.ended.clear();
    this.notices.clear();
    this.incomplete = false;
    this.publish();
  }
  publish(phase = 'idle', text = '', motion = phase) {
    if (this.quiet) text = '';
    const key = phase === 'idle' && !text ? '' : phase + '/' + motion + '/' + text;
    if (key === this.last) return;
    this.last = key;
    this.send({ type: 'work-activity', phase, text, ...(motion !== phase && { motion }) });
  }
  event(data, now) {
    const { source, event, key } = data || {};
    if (typeof source !== 'string' || !Object.hasOwn(names, source) || !events.has(event) ||
        typeof key !== 'string' || !/^[0-9a-f]{16}$/.test(key)) return false;
    const id = source + key;
    if (this.ended.has(id)) {
      if (event === 'after' || ['stop', 'interrupt', 'error'].includes(event)) return true;
      this.ended.delete(id);
    }
    const job = this.jobs.get(id) || { source, count: 0, tools: 0, start: now };
    job.at = now;
    if (['stop', 'interrupt', 'error'].includes(event)) {
      if (!this.jobs.size && !this.notices.size) this.incomplete = false;
      const phase = event === 'stop' ? 'done' : event === 'error' ? 'error' : 'interrupted';
      this.finish(id, job, phase, now);
    } else {
      // A new batch must not inherit the previous batch's end notifications.
      if (!this.jobs.size) {
        this.notices.clear();
        this.incomplete = false;
      }
      if (!this.jobs.has(id)) this.notices.delete(source);
      this.jobs.delete(id);
      if (event === 'tool') { job.tools++; job.count++; }
      if (event === 'after') job.tools = Math.max(0, job.tools - 1);
      if (event === 'think') job.tools = 0;
      job.phase = event === 'approval' ? 'waiting' : event === 'background' ? 'background' :
        job.tools ? 'working' : 'thinking';
      if (event === 'tool') job.hold = now + 1100;
      this.jobs.set(id, job);
      if (this.jobs.size > 32) this.jobs.delete(this.jobs.keys().next().value);
    }
    this.tick(now);
    return true;
  }
  tick(now) {
    if (!this.jobs.size && !this.notices.size && !this.last) return;
    const active = new Map();
    for (const [id, job] of this.jobs) {
      if (now - job.at > expiry) { this.finish(id, job, 'timeout', now); continue; }
      const phase = job.phase === 'thinking' && now < job.hold ? 'working' : job.phase;
      // Keep fast tool labels readable, but let the pose follow events immediately.
      const group = active.get(job.source) || { phase: 'idle', motion: 'idle', count: 0 };
      group.motion = higher(group.motion, job.phase);
      group.phase = higher(group.phase, phase);
      group.count++;
      active.set(job.source, group);
    }
    for (const [source, notice] of this.notices) {
      if (now >= notice.until) this.notices.delete(source);
    }

    // Give each assistant a stable row. Only the shared motion follows priority.
    const rows = [];
    let display = 'idle', motion = 'idle';
    const both = Object.keys(names).every(source => active.has(source) || this.notices.has(source));
    for (const [source, name] of Object.entries(names)) {
      const group = active.get(source);
      const notice = this.notices.get(source);
      if (!group && !notice) continue;
      const phase = group?.phase ?? notice.phase;
      display = higher(display, phase);
      motion = higher(motion, group?.motion ?? phase);
      const important = notice && (notice.watched || notice.phase === 'error');
      const live = group && (!this.attention || phase === 'waiting');
      if (!live && !important && this.attention) continue;
      const marker = phase === 'done' ? '✓' : markers[source];
      let row = name + (both ? '  ' + marker + ' ' : ' · ') + labels[phase];
      if (group?.count > 1) row += ' · ' + group.count + ' 项';
      if (group && important) {
        const previous = notice.phase === 'error' ? '另有异常' : '上轮' + labels[notice.phase].replace('本轮', '');
        row = live ? row + ' · ' + previous : name + ' · ' + previous;
        if (notice.phase === 'error') {
          display = higher(display, 'error');
          motion = higher(motion, 'error');
        }
      }
      if (!group && !active.size && this.notices.size === 1 && notice.summary) row += '，' + notice.summary;
      rows.push(row);
    }
    // A later successful stop must not turn a failed batch into a celebration.
    if (display === 'done' && this.incomplete) display = motion = 'idle';
    this.publish(display, rows.join('\n'), motion);
  }
}
module.exports = { WorkTracker };
