'use strict';

const example = `# ABCBA 课堂测试谱（4/4），校准数值按所选录音修改
标题: 威廉·退尔终曲 · 课堂练习
拍号: 4/4
速度: 143.28
伴奏: 中国交响乐团 - 威廉退尔序曲 [mqms2].ogg
起始时间: 14.368

[乐器]
D = 大鼓 🥁
W = 木鱼 🪵
R = 串铃 🔔
S = 铃鼓 🪇
T = 三角铁 🔺
B = 挥马鞭 🪢

[小节 前奏]
B: X - - - 

[小节 木鱼]
W: x x x x

[小节 木鱼串铃]
W: x x x x
R: x x x x

[小节 三角铁]
T: x - - -

[小节 串铃铃鼓]
R: x x x x
S: x x x x

[小节 串铃铃鼓大鼓]
R: x x x x
S: x x x x
D: X - - -

[小节 合奏1]
W: x x x x
R: x x x x
S: x x x x
T: x x x x
D: x x x x

[小节 合奏1半]
W: x x 
R: x x 
S: x x
T: x x
D: x x

[小节 合奏21]
W: - - - - 
R: - - - - 
S: - - - - 
T: x x x x 
D: x - - - 

[小节 合奏22]
W: x x x x 
R: - - - - 
S: - - - - 
T: - - - -  
D: x - - - 

[小节 合奏23]
W: - - - -
R: x x x x
S: - - - -
T: - - - - 
D: x - - -

[小节 合奏24]
W: - - - -
R: - - - -
S: x x x x
T: - - - - 
D: x - - -

[小节 休息]
R: - - - -

[小节 两拍合奏]
W: x - x -
R: x - x -
S: x - x -
T: x - x -
D: x - x -

[乐段]
P = 前奏*8
A = 木鱼*4
B = 木鱼串铃*8
J = 三角铁*4
J2 = 三角铁*2
J3 = 三角铁*4
C = 串铃铃鼓*8
D = 串铃铃鼓大鼓*8
E1 = (合奏1 合奏1 合奏1 合奏1半  合奏1 合奏1 合奏1 合奏1 合奏1 合奏1 合奏21 合奏22 合奏23 合奏24)
E2 = (合奏1 合奏1 合奏1 合奏1 合奏1 合奏1 合奏1 合奏1 合奏21 合奏22 合奏23 合奏24)
F = 合奏1*2
G = 休息*5
H = 两拍合奏*4

[曲式]
A A B J A A C J J2 J J C D J3 A E1 E2 F G F H

[速度]
J = 138
J2 = 138
E1 = 146.26
E2 = 161.49
G = 161
F = 161
H = 161`;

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
  // 拍号仅作参考：决定空小节的默认长度，不再限制各小节的实际拍数。
  const meter = fields.get('拍号')?.content ?? '4/4';
  const meterMatch = meter.match(/^(\d+)\s*\/\s*(\d+)$/);
  const beats = meterMatch ? Number(meterMatch[1]) : NaN;
  if (!Number.isSafeInteger(beats) || beats < 1 || Number(meterMatch[2]) < 1) {
    failAt(fields.get('拍号')?.line, '拍号须写成 N/D（如 4/4），仅作参考');
  }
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
    const inherited = bar.parent ? resolve(bar.parent, bar.line, depth + 1) : undefined;
    const patterns = new Map(inherited?.patterns ?? []);
    let barBeats;
    for (const [id, row] of bar.rows) {
      if (!instruments.has(id)) failAt(row.line, `未定义乐器 ${id}`);
      const groups = row.content.split(/\s+/);
      if (groups.some(group => !/^[xX-]+$/.test(group))) {
        failAt(row.line, '拍内使用 x、X 或 -，声部不能为空');
      }
      if (barBeats === undefined) barBeats = groups.length;
      else if (groups.length !== barBeats) {
        failAt(row.line, `同一小节各声部拍数须一致（${barBeats} 拍与 ${groups.length} 拍）`);
      }
      patterns.set(id, groups);
    }
    // 本节没有写声部时，沿用继承来的拍数；都没有则按拍号参考值。
    if (barBeats === undefined) barBeats = inherited?.beats ?? beats;
    for (const [id, groups] of patterns) {
      if (groups.length !== barBeats) {
        failAt(bar.line, `小节 ${name} 各声部拍数须一致（${id} 为 ${groups.length} 拍，本节为 ${barBeats} 拍）`);
      }
    }
    unresolved.delete(name);
    bar.beats = barBeats;
    bar.patterns = patterns;
    return bar;
  }
  for (const name of templates.keys()) resolve(name);
  const groups = new Map();
  for (const [name, section] of sections) {
    groups.set(name, expand(section.content, token => {
      const partial = token.includes('/') && !templates.has(token);
      const fraction = partial && token.match(/^([^\s()*/]+)\/(\d+)$/);
      if (partial && !fraction) failAt(section.line, `无法识别半小节写法 ${token}，应为 小节名/正整数`);
      const bar = resolve(fraction ? fraction[1] : token, section.line);
      let ticks = bar.beats * 12;
      if (partial) {
        const divisor = Number(fraction[2]);
        if (!Number.isSafeInteger(divisor) || divisor < 2) failAt(section.line, '半小节除数须为大于 1 的整数');
        ticks /= divisor;
      }
      return [{ bar, ticks }];
    }, message => failAt(section.line, message)));
  }
  const order = expand(form.map(row => row.value).join(' '), id => {
    if (!groups.has(id)) {
      const line = form.find(row => row.value.match(/[^\s()*]+/g)?.includes(id))?.line;
      if (id.includes('/')) failAt(line, `曲式中不能使用半小节写法 ${id}，请写在乐段里`);
      failAt(line, `找不到乐段 ${id}`);
    }
    return [id];
  }, message => failAt(form[0].line, message));
  const measures = [];
  const measureTicks = [];
  const segments = [];
  const occurrences = new Map();
  for (const name of order) {
    const bars = groups.get(name);
    if (measures.length + bars.length > MAX_ITEMS) failAt(0, '曲式展开超过 4000 小节');
    const occurrence = (occurrences.get(name) || 0) + 1;
    occurrences.set(name, occurrence);
    segments.push({
      name, occurrence,
      barNames: bars.map(entry => entry.bar.name),
      barTicks: bars.map(entry => entry.ticks),
    });
    for (const { bar, ticks } of bars) {
      measures.push(bar);
      measureTicks.push(ticks);
    }
  }
  const result = {
    title: fields.get('标题')?.content || '未命名乐谱',
    audioName: fields.get('伴奏')?.content || '',
    meter, beats, bpm, offset, parts, measures, measureTicks, segments, tempos,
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
  const starts = [];
  const breakpoints = [];
  let tick = 0;
  let seconds = score.offset;
  let lastBpm;
  let measureIndex = 0;
  for (const segment of score.segments) {
    segment.startTick = tick;
    segment.startMeasure = measureIndex;
    for (let index = 0; index < segment.barBpms.length; index++) {
      const bpm = segment.barBpms[index];
      const ticks = segment.barTicks[index];
      starts.push(tick);
      if (bpm !== lastBpm) {
        breakpoints.push({ startTick: tick, startSeconds: seconds, bpm });
        lastBpm = bpm;
      }
      tick += ticks;
      seconds += ticks * 5 / bpm;
      measureIndex++;
    }
    segment.endTick = tick;
  }
  if (!breakpoints.length) breakpoints.push({ startTick: 0, startSeconds: score.offset, bpm: score.bpm });
  score.measureStarts = starts;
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

function measureIndexAt(score, tick) {
  const starts = score.measureStarts;
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (starts[mid] <= tick) low = mid;
    else high = mid - 1;
  }
  return low;
}

function tempoTargetAt(score, tick) {
  if (!Number.isFinite(tick) || tick < 0) return undefined;
  const at = Math.min(tick, Math.max(0, score.endTick - 1e-6));
  const barIndex = measureIndexAt(score, at);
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

// 单声部练习：从 fromTick（含）起该声部下一个音符的 tick；没有则返回 null。
// 与 draw() 一致按每拍 12 tick 定位，半小节只取小节时长内的部分。
function nextNoteTick(compiled, partId, fromTick) {
  const from = Math.max(0, Number.isFinite(fromTick) ? fromTick : 0);
  const first = measureIndexAt(compiled, from);
  for (let index = first; index < compiled.measures.length; index++) {
    const groups = compiled.measures[index].patterns.get(partId) || [];
    const start = compiled.measureStarts[index];
    const ticks = compiled.measureTicks[index];
    for (let beat = 0; beat < groups.length; beat++) {
      if (beat * 12 >= ticks - 1e-9) break;
      const cells = groups[beat];
      for (let slot = 0; slot < cells.length; slot++) {
        if (cells[slot] === '-') continue;
        const at = start + 12 * (beat + slot / cells.length);
        if (at >= start + ticks - 1e-9) continue;
        if (at >= from - 1e-6) return at;
      }
    }
  }
  return null;
}

// 单声部练习：返回 (fromTick, toTick] 区间内该声部所有音符的 tick（升序）。
// 与 draw() / nextNoteTick() 使用同一套按拍 12 tick 的定位规则。
function noteTicksBetween(compiled, partId, fromTick, toTick) {
  const hits = [];
  const from = fromTick;
  const to = Math.min(compiled.endTick, toTick);
  if (to <= from) return hits;
  const first = measureIndexAt(compiled, from);
  for (let index = first; index < compiled.measures.length; index++) {
    const start = compiled.measureStarts[index];
    if (start >= to) break;
    const groups = compiled.measures[index].patterns.get(partId) || [];
    const ticks = compiled.measureTicks[index];
    for (let beat = 0; beat < groups.length; beat++) {
      if (beat * 12 >= ticks - 1e-9) break;
      const cells = groups[beat];
      for (let slot = 0; slot < cells.length; slot++) {
        if (cells[slot] === '-') continue;
        const at = start + 12 * (beat + slot / cells.length);
        if (at >= start + ticks - 1e-9) continue;
        if (at > from + 1e-6 && at <= to + 1e-6) hits.push(at);
      }
    }
  }
  return hits;
}

// 单声部练习：当前是否演奏，以及休息时还差多少整拍开始。
// 返回 { playing, nextTick, beatsLeft }；beatsLeft 至少为 1，无后续音符时为 null。
function partStateAt(compiled, partId, tick) {
  const at = Number.isFinite(tick) ? tick : 0;
  let playing = false;
  if (at >= 0 && at < compiled.endTick) {
    const index = measureIndexAt(compiled, at);
    const start = compiled.measureStarts[index];
    const groups = compiled.measures[index].patterns.get(partId) || [];
    const beatInBar = Math.floor((at - start) / 12);
    const group = groups[beatInBar] || '';
    const within = (at - start) - beatInBar * 12;
    const slot = Math.max(0, Math.min(group.length ? group.length - 1 : 0, Math.floor(within / 12 * group.length)));
    playing = group[slot] === 'x' || group[slot] === 'X';
  }
  const nextTick = at >= compiled.endTick ? null : nextNoteTick(compiled, partId, at);
  return {
    playing,
    nextTick,
    beatsLeft: nextTick === null ? null : Math.max(1, Math.ceil((nextTick - at) / 12 - 1e-6)),
  };
}
