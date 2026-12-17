import type { PetCompanionState, WorkPhase } from '../types/petBridge';
import { focusBadge } from './petCompanion.ts';

export type OverheadBubbleKind = 'speech' | 'pill';

export interface OverheadDisplay {
  kind: OverheadBubbleKind;
  text: string;
  pulsing: boolean;
}

export interface OverheadInput {
  chatPhase: 'idle' | 'thinking' | 'reply' | 'message';
  chatText: string;
  noticeText: string;
  workPhase: WorkPhase;
  workText: string;
  companion: PetCompanionState | null;
}

function workSources(text: string): string[] {
  const found: string[] = [];
  if (/\bCodex\b/.test(text)) found.push('Codex');
  if (/\bAGY\b/.test(text)) found.push('AGY');
  return found;
}

function joinSources(sources: string[]): string {
  if (sources.length >= 2) return sources[0] + ' 和 ' + sources[1];
  return sources[0] || '助手';
}

function compactWorkRow(line: string): string {
  const name = /^Codex\b/.test(line) ? 'Codex' : /^AGY\b/.test(line) ? 'AGY' : '';
  const prefix = name ? name + ' ' : '';
  const count = /·\s*(\d+\s*项)/.exec(line)?.[1];
  const suffix = count ? ' ' + count : '';
  if (line.includes('等你确认')) return prefix + '等确认' + suffix;
  if (line.includes('需要检查')) return prefix + '有异常';
  if (line.includes('正在处理')) return prefix + '处理中' + suffix;
  if (line.includes('正在思考')) return prefix + '思考中' + suffix;
  if (line.includes('后台任务')) return prefix + '后台运行' + suffix;
  if (line.includes('本轮结束')) return prefix + '已完成';
  if (line.includes('已中断')) return prefix + '已中断';
  return line;
}

/**
 * Formats work status into either:
 * - a short natural speech reminder when user attention is actually needed (waiting / error / done), OR
 * - an ultra-compact overhead status pill while background tools are running.
 */
export function formatWorkDisplay(phase: WorkPhase, text: string): OverheadDisplay | null {
  const clean = text.trim();
  if (!clean || phase === 'idle') return null;

  if (phase === 'waiting') {
    const waitingLines = clean.split('\n').filter((l) => l.includes('等你确认'));
    const who = joinSources(workSources(waitingLines.join('\n') || clean));
    return { kind: 'speech', text: `${who} 在等你确认哦`, pulsing: false };
  }
  if (phase === 'error') {
    const errLines = clean.split('\n').filter((l) => l.includes('需要检查') || l.includes('异常'));
    const who = joinSources(workSources(errLines.join('\n') || clean));
    return { kind: 'speech', text: `${who} 这边有点异常，快看看吧`, pulsing: false };
  }
  if (phase === 'done') {
    const who = joinSources(workSources(clean));
    return { kind: 'speech', text: `${who} 这轮忙完啦`, pulsing: false };
  }

  const parts = clean
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map(compactWorkRow);
  if (!parts.length) return null;
  return {
    kind: 'pill',
    text: parts.join(' · '),
    pulsing: phase === 'thinking' || phase === 'working',
  };
}

/**
 * Resolves the single overhead element above the pet's crown so text NEVER covers
 * the character's artwork and status pills never impersonate speech bubbles.
 */
export function resolveOverheadDisplay(input: OverheadInput): OverheadDisplay | null {
  if (input.chatPhase !== 'idle') {
    const text = input.chatText.trim();
    if (text) {
      return { kind: 'speech', text, pulsing: input.chatPhase === 'thinking' };
    }
    if (input.chatPhase === 'thinking') {
      return { kind: 'pill', text: '思考中', pulsing: true };
    }
  }

  const notice = input.noticeText.trim();
  if (notice) {
    return { kind: 'speech', text: notice, pulsing: false };
  }

  const work = formatWorkDisplay(input.workPhase, input.workText);
  if (work?.kind === 'speech') {
    return work;
  }

  const timer = input.companion ? focusBadge(input.companion).replace(/\s{2,}/g, ' ') : '';
  const pillParts: string[] = [];
  if (work?.text) pillParts.push(work.text);
  if (timer) pillParts.push(timer);
  if (!pillParts.length) return null;

  return {
    kind: 'pill',
    text: pillParts.join(' · '),
    pulsing: Boolean(work?.pulsing),
  };
}
