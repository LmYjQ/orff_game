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
        if (!['乐器', '乐段', '曲式'].includes(name)) failAt(line, `无法识别 [${name}]`);
        mode = name;
      }
      continue;
    }
    if (mode === '曲式') {
      form.push({ value, line });
      continue;
    }
    const pattern = ['乐器', '乐段'].includes(mode) ? /^([^\s=()*]+)\s*=\s*(.+)$/ : /^([^\s:：]+)\s*[:：]\s*(.*)$/;
    const entry = value.match(pattern);
    if (!entry) failAt(line, '无法识别此行');
    const [, id, content] = entry;
    const target = ({ 乐器: instruments, 小节: measure?.rows, 乐段: sections })[mode] || fields;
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
    segments.push({ name, occurrence, startTick: measures.length * beats * 12 });
    for (const bar of bars) measures.push(bar);
  }
  return {
    title: fields.get('标题')?.content || '未命名乐谱',
    audioName: fields.get('伴奏')?.content || '',
    meter, beats, bpm, offset, parts, measures, segments,
    endTick: measures.length * beats * 12,
  };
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

function tickAt(seconds, bpm, offset) {
  return (seconds - offset) * bpm / 5;
}

function secondsAt(tick, bpm, offset) {
  return offset + tick * 5 / bpm;
}
