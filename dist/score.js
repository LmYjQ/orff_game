'use strict';

const example = `# ABCBA 课堂测试谱（4/4），校准数值按所选录音修改
标题: 威廉·退尔终曲 · 课堂练习
拍号: 4/4
速度: 120
伴奏: william-tell-local.mp3
起始时间: 8.400

[乐器]
D = 小鼓 🥁
W = 双响筒 🪵
S = 沙锤 🪇

[小节 走步]
D: X - X -
W: - x - x

[小节 马蹄]
D: X x X x
W: --xx --xx --xx --xx

[小节 齐奏]
D: X - X -
W: X - X -
S: X - X -

[乐段]
A = 走步*2
B = 马蹄 走步
C = 齐奏*2

[曲式]
A B C B A`;

const MAX_ITEMS = 4000;
const fieldPattern = /^([ \t]*)(标题|拍号|速度|伴奏|起始时间)(\s*[:：][ \t]*)([^#]*?)([ \t]*(?:#.*)?)$/;
const tempoLinePattern = /^([ \t]*)([^\s=()*]+)(\s*=\s*)([^#]*?)([ \t]*(?:#.*)?)$/;

function expand(expression, lookup, fail) {
  const tokens = expression.match(/[^\s()*]+|[()*]/g) || [];
  let index = 0;
  function sequence(depth) {
    if (depth > 32) fail('括号嵌套过深');
    const items = [];
    while (index < tokens.length && tokens[index] !== ')') {
      const token = tokens[index++];
      if (token === '*') fail('重复号前缺少名称或组合');
      const group = token === '(' ? sequence(depth + 1) : lookup(token);
      if (token === '(' && tokens[index++] !== ')') fail('缺少右括号');
      let count = 1;
      if (tokens[index] === '*') {
        index++;
        count = Number(tokens[index++]);
        if (!Number.isSafeInteger(count) || count < 1) fail('重复次数必须是正整数');
      }
      if (items.length + group.length * count > MAX_ITEMS) fail('展开超过 4000 项');
      for (let repeat = 0; repeat < count; repeat++) items.push(...group);
    }
    if (!items.length) fail('组合不能为空');
    return items;
  }
  const result = sequence(0);
  if (index !== tokens.length) fail('多余的右括号');
  return result;
}

function compile(source) {
  const fields = new Map();
  const instruments = new Map();
  const templates = new Map();
  const sections = new Map();
  const tempos = new Map();
  const form = [];
  let mode = '';
  let measure;
  const failAt = (line, message) => { throw new Error(line ? `第 ${line} 行 · ${message}` : message); };
  for (const [index, raw] of source.split(/\r?\n/).entries()) {
    const line = index + 1;
    const value = raw.split('#', 1)[0].trim();
    if (!value) continue;
    const header = value.match(/^\[(.+)\]$/);
    if (header) {
      const name = header[1].trim();
      const bar = name.match(/^小节\s+([^\s()*]+)(?:\s+继承\s+([^\s()*]+))?$/);
      if (bar) {
        if (templates.has(bar[1])) failAt(line, `小节 ${bar[1]} 重复定义`);
        measure = { parent: bar[2], rows: new Map(), line, name: bar[1] };
        templates.set(bar[1], measure);
        mode = '小节';
      } else {
        if (!['乐器', '乐段', '曲式', '速度'].includes(name)) failAt(line, `无法识别 [${name}]`);
        mode = name;
      }
      continue;
    }
    if (mode === '曲式') {
      form.push({ value, line });
      continue;
    }
    const pattern = ['乐器', '乐段', '速度'].includes(mode) ? /^([^\s=()*]+)\s*=\s*(.+)$/ : /^([^\s:：]+)\s*[:：]\s*(.*)$/;
    const entry = value.match(pattern);
    if (!entry) failAt(line, '无法识别此行');
    const [, id, content] = entry;
    const target = ({ 乐器: instruments, 小节: measure?.rows, 乐段: sections, 速度: tempos })[mode] || fields;
    if (target.has(id)) failAt(line, `${id} 重复定义`);
    target.set(id, { content, line });
  }
  const meter = fields.get('拍号')?.content ?? '4/4';
  const beats = Number(meter[0]);
  if (!/^[234]\/4$/.test(meter)) failAt(fields.get('拍号')?.line, '拍号须为 2/4、3/4 或 4/4');
  const bpm = Number(fields.get('速度')?.content ?? 120);
  const offset = Number(fields.get('起始时间')?.content ?? 0);
  if (!Number.isFinite(bpm) || bpm <= 0) failAt(fields.get('速度')?.line, '速度须为正数');
  if (!Number.isFinite(offset) || offset < 0) failAt(fields.get('起始时间')?.line, '起始时间须为非负秒数');
  for (const [name, entry] of tempos) {
    const value = Number(entry.content);
    if (!Number.isFinite(value) || value <= 0) failAt(entry.line, `速度 ${name} 须为正数`);
    if (templates.has(name) && sections.has(name)) failAt(entry.line, `速度 ${name} 同时是小节和乐段，请改名`);
    if (!templates.has(name) && !sections.has(name)) failAt(entry.line, `找不到乐段或小节 ${name}`);
    entry.bpm = value;
  }
  if (!instruments.size) failAt(0, '请定义至少一个乐器');
  if (!form.length) failAt(0, '请填写曲式');
  const parts = [...instruments].map(([id, entry]) => ({ id, label: entry.content }));
  const unresolved = new Set();
  function resolve(name, line, depth = 0) {
    const bar = templates.get(name);
    if (!bar) failAt(line, `找不到小节 ${name}`);
    if (bar.patterns) return bar;
    if (unresolved.has(name)) failAt(bar.line, `小节 ${name} 循环继承`);
    if (depth > 128) failAt(bar.line, '小节继承过深');
    unresolved.add(name);
    const patterns = new Map(bar.parent ? resolve(bar.parent, bar.line, depth + 1).patterns : []);
    for (const [id, row] of bar.rows) {
      if (!instruments.has(id)) failAt(row.line, `未定义乐器 ${id}`);
      const groups = row.content.split(/\s+/);
      if (groups.length !== beats || groups.some(group => !/^[xX-]+$/.test(group))) {
        failAt(row.line, `每个声部须有 ${beats} 拍，拍内使用 x、X 或 -`);
      }
      patterns.set(id, groups);
    }
    unresolved.delete(name);
    bar.patterns = patterns;
    return bar;
  }
  for (const name of templates.keys()) resolve(name);
  const groups = new Map();
  for (const [name, section] of sections) {
    groups.set(name, expand(section.content, id => [resolve(id, section.line)], message => failAt(section.line, message)));
  }
  const order = expand(form.map(row => row.value).join(' '), id => {
    if (!groups.has(id)) failAt(form.find(row => row.value.match(/[^\s()*]+/g)?.includes(id))?.line, `找不到乐段 ${id}`);
    return [id];
  }, message => failAt(form[0].line, message));
  const measures = [];
  const segments = [];
  const occurrences = new Map();
  for (const name of order) {
    const bars = groups.get(name);
    if (measures.length + bars.length > MAX_ITEMS) failAt(0, '曲式展开超过 4000 小节');
    const occurrence = (occurrences.get(name) || 0) + 1;
    occurrences.set(name, occurrence);
    segments.push({ name, occurrence, barNames: bars.map(bar => bar.name) });
    for (const bar of bars) measures.push(bar);
  }
  const result = {
    title: fields.get('标题')?.content || '未命名乐谱',
    audioName: fields.get('伴奏')?.content || '',
    meter, beats, bpm, offset, parts, measures, segments, tempos,
    barNames: new Set(templates.keys()),
    sectionNames: new Set(sections.keys()),
  };
  rebuildTempo(result);
  return result;
}

function updateField(source, field, value) {
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r?\n/);
  const index = lines.findIndex(line => fieldPattern.exec(line)?.[2] === field);
  if (index === -1) {
    const header = lines.findIndex(line => /^\s*\[/.test(line));
    lines.splice(header === -1 ? lines.length : header, 0, `${field}: ${value}`);
  } else {
    const [, indent, name, separator, , suffix] = fieldPattern.exec(lines[index]);
    lines[index] = `${indent}${name}${separator}${value}${suffix}`;
  }
  return lines.join(newline);
}

function updateTempo(source, name, value) {
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r?\n/);
  const blocks = [];
  for (let start = 0; start < lines.length; start++) {
    if (!/^\s*\[\s*速度\s*\]\s*(?:#.*)?$/.test(lines[start])) continue;
    let end = lines.length;
    for (let next = start + 1; next < lines.length; next++) {
      if (/^\s*\[/.test(lines[next])) { end = next; break; }
    }
    blocks.push({ start, end });
  }
  if (!blocks.length) {
    const header = lines.findIndex(line => /^\s*\[/.test(line));
    const insert = header === -1 ? lines.length : header;
    lines.splice(insert, 0, '[速度]', `${name} = ${value}`, '');
    return lines.join(newline);
  }
  for (const { start, end } of blocks) {
    for (let index = start + 1; index < end; index++) {
      const entry = tempoLinePattern.exec(lines[index]);
      if (entry?.[2] !== name) continue;
      const [, indent, key, separator, , suffix] = entry;
      lines[index] = `${indent}${key}${separator}${value}${suffix}`;
      return lines.join(newline);
    }
  }
  const { start, end } = blocks[0];
  let insert = end;
  while (insert > start + 1 && !lines[insert - 1].trim()) insert--;
  lines.splice(insert, 0, `${name} = ${value}`);
  return lines.join(newline);
}

function rebuildTempo(score) {
  for (const segment of score.segments) {
    const sectionBpm = score.tempos.get(segment.name)?.bpm ?? score.bpm;
    segment.bpm = sectionBpm;
    segment.barBpms = segment.barNames.map(name => score.tempos.get(name)?.bpm ?? sectionBpm);
  }
  return buildTiming(score);
}

function buildTiming(score) {
  const barTicks = score.beats * 12;
  const breakpoints = [];
  let tick = 0;
  let seconds = score.offset;
  let lastBpm;
  for (const segment of score.segments) {
    segment.startTick = tick;
    for (const bpm of segment.barBpms) {
      if (bpm !== lastBpm) {
        breakpoints.push({ startTick: tick, startSeconds: seconds, bpm });
        lastBpm = bpm;
      }
      tick += barTicks;
      seconds += barTicks * 5 / bpm;
    }
    segment.endTick = tick;
  }
  if (!breakpoints.length) breakpoints.push({ startTick: 0, startSeconds: score.offset, bpm: score.bpm });
  score.endTick = tick;
  score.timing = { breakpoints, endTick: tick, endSeconds: seconds };
  return score.timing;
}

function lastBreakpoint(list, key, value) {
  let low = 0;
  let high = list.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (list[mid][key] <= value) low = mid;
    else high = mid - 1;
  }
  return list[low];
}

function tickAt(seconds, timing) {
  if (!timing?.breakpoints?.length) throw new Error('缺少分段计时表');
  const point = lastBreakpoint(timing.breakpoints, 'startSeconds', seconds);
  return point.startTick + (seconds - point.startSeconds) * point.bpm / 5;
}

function secondsAt(tick, timing) {
  if (!timing?.breakpoints?.length) throw new Error('缺少分段计时表');
  const point = lastBreakpoint(timing.breakpoints, 'startTick', tick);
  return point.startSeconds + (tick - point.startTick) * 5 / point.bpm;
}

function tempoTargetAt(score, tick) {
  if (!Number.isFinite(tick)) return undefined;
  const barTicks = score.beats * 12;
  const at = Math.min(tick, Math.max(0, score.endTick - 1e-6));
  const barIndex = Math.floor(at / barTicks);
  if (barIndex < 0 || barIndex >= score.measures.length) return undefined;
  const barName = score.measures[barIndex].name;
  if (score.tempos.has(barName)) return { name: barName, kind: '小节' };
  const index = score.segments.findLastIndex(segment => segment.startTick <= at);
  if (index < 0) return undefined;
  const name = score.segments[index].name;
  return { name, kind: '乐段' };
}

function bpmAt(score, tick) {
  const target = tempoTargetAt(score, tick);
  if (!target) return score.bpm;
  const entry = score.tempos.get(target.name);
  if (entry) return entry.bpm;
  const index = score.segments.findLastIndex(segment => segment.startTick <= tick);
  return index >= 0 ? score.segments[index].bpm : score.bpm;
}
