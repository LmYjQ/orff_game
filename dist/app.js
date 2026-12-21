'use strict';

const ui = Object.fromEntries([...document.querySelectorAll('[id]')].map(element => [element.id, element]));
const { audio, tracks, source } = ui;
const context = tracks.getContext('2d');
const colors = ['#b75038', '#246d83', '#58803d', '#815599'];
const subscripts = '₀₁₂₃₄₅₆₇₈₉';
let score;
let mediaUrl;
let mediaFile;
let frame;
let segmentButtons = [];
let soloButtons = [];
let soloPartId = null;
let sfxContext;
let sfxMaster;
let sfxEnabled = true;
let lastTick = 0;
let lastTickValid = false;
let noiseBuffer;
let scoreFileRequest = 0;
let taps = [];
let timingEpoch = 0;
const defaultMedia = { name: '中国交响乐团 - 威廉退尔序曲 [mqms2].ogg', url: 'media/william-tell.ogg' };
const ready = () => Boolean(mediaUrl && !audio.error && Number.isFinite(audio.duration) && audio.duration > 0);
const endSeconds = () => score.timing.endSeconds;
const format = seconds => seconds.toFixed(3);

const waveLayer = document.createElement('canvas');
const waveLayerContext = waveLayer.getContext('2d');
const waveContext = ui.wave.getContext('2d');
const WAVE_RATE = 500;
const WAVE_MIN_SPAN = 0.2;
let waveData;
let waveVersion = 0;
let waveRequest = 0;
let waveView = { start: 0, end: 0 };
let waveSignatureCache = '';
let wavePointer;
let decodeContext;

const viewSpan = () => Math.max(1e-3, waveView.end - waveView.start);

function waveTimeAt(clientX) {
  const rect = ui.wave.getBoundingClientRect();
  return waveView.start + (clientX - rect.left) / Math.max(1, rect.width) * viewSpan();
}

function setWaveButtons() {
  for (const button of [ui.zoomIn, ui.zoomOut, ui.zoomFit]) button.disabled = !waveData;
}

function computePeaks(buffer) {
  const count = Math.max(1, Math.ceil(buffer.duration * WAVE_RATE));
  const peaks = new Float32Array(count * 2);
  const channels = [];
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) channels.push(buffer.getChannelData(channel));
  const samplesPerBin = buffer.sampleRate / WAVE_RATE;
  for (let bin = 0; bin < count; bin++) {
    const from = Math.floor(bin * samplesPerBin);
    const to = Math.min(buffer.length, Math.floor((bin + 1) * samplesPerBin));
    let low = 0;
    let high = 0;
    for (const data of channels) {
      for (let sample = from; sample < to; sample++) {
        const value = data[sample];
        if (value < low) low = value;
        if (value > high) high = value;
      }
    }
    peaks[bin * 2] = low;
    peaks[bin * 2 + 1] = high;
  }
  return { peaks, rate: WAVE_RATE, count, duration: buffer.duration };
}

async function loadWave(source) {
  const request = ++waveRequest;
  waveData = undefined;
  waveVersion++;
  waveView = { start: 0, end: 0 };
  waveSignatureCache = '';
  ui.waveStatus.textContent = '';
  setWaveButtons();
  drawWave();
  try {
    let data;
    if (typeof source === 'string') {
      const response = await fetch(source);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      data = await response.arrayBuffer();
    } else {
      data = await source.arrayBuffer();
    }
    if (!decodeContext) decodeContext = new (window.AudioContext || window.webkitAudioContext)();
    const buffer = await decodeContext.decodeAudioData(data);
    if (request !== waveRequest) return;
    waveData = computePeaks(buffer);
    waveVersion++;
    waveView = { start: 0, end: waveData.duration };
    setWaveButtons();
    drawWave();
  } catch {
    if (request !== waveRequest) return;
    ui.waveStatus.textContent = '无法解码该音频，波形不可用；仍可尝试直接播放。';
    setWaveButtons();
    drawWave();
  }
}

// ===== 单声部打击乐音效：Web Audio 程序合成，无需下载音频素材 =====
function sfxSetup() {
  if (sfxContext) return sfxContext;
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return null;
  sfxContext = new AudioContextClass();
  sfxMaster = sfxContext.createGain();
  sfxMaster.gain.value = ui.sfxVolume ? ui.sfxVolume.valueAsNumber : 0.75;
  sfxMaster.connect(sfxContext.destination);
  const length = Math.ceil(sfxContext.sampleRate * 0.6);
  noiseBuffer = sfxContext.createBuffer(1, length, sfxContext.sampleRate);
  const data = noiseBuffer.getChannelData(0);
  for (let index = 0; index < length; index++) data[index] = Math.random() * 2 - 1;
  return sfxContext;
}

function sfxResume() {
  if (!sfxSetup()) return;
  if (sfxContext.state === 'suspended') void sfxContext.resume();
}

function sfxTone(at, freq, endFreq, peak, decay, type = 'sine') {
  const osc = sfxContext.createOscillator();
  const gain = sfxContext.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, at);
  if (endFreq && endFreq !== freq) osc.frequency.exponentialRampToValueAtTime(endFreq, at + decay);
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(peak, at + 0.006);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + decay);
  osc.connect(gain).connect(sfxMaster);
  osc.start(at);
  osc.stop(at + decay + 0.02);
}

function sfxNoise(at, filterType, freq, q, peak, decay) {
  const src = sfxContext.createBufferSource();
  src.buffer = noiseBuffer;
  const filter = sfxContext.createBiquadFilter();
  filter.type = filterType;
  filter.frequency.value = freq;
  filter.Q.value = q;
  const gain = sfxContext.createGain();
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(peak, at + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + decay);
  src.connect(filter).connect(gain).connect(sfxMaster);
  src.start(at, Math.random() * 0.2);
  src.stop(at + decay + 0.02);
}

const sfxVoices = {
  D: at => { // 大鼓：低频下扫 + 鼓皮噪声
    sfxTone(at, 150, 52, 0.85, 0.4);
    sfxNoise(at, 'lowpass', 420, 0.8, 0.18, 0.09);
  },
  W: at => { // 木鱼：短促木质敲击
    sfxTone(at, 1150, 760, 0.3, 0.13, 'triangle');
    sfxNoise(at, 'bandpass', 2100, 5, 0.18, 0.07);
  },
  R: at => { // 串铃：高频金属串铃
    for (const [ratio, peak] of [[1, 0.2], [1.63, 0.14], [2.37, 0.09]]) {
      sfxTone(at, 3100 * ratio, 3100 * ratio * 0.97, peak, 0.28);
    }
    sfxNoise(at, 'highpass', 5200, 0.7, 0.22, 0.16);
  },
  S: at => { // 铃鼓：沙沙鼓面 + 铃片
    sfxNoise(at, 'bandpass', 3800, 1.2, 0.55, 0.22);
    sfxNoise(at, 'highpass', 6500, 0.7, 0.24, 0.3);
    sfxTone(at, 1200, 900, 0.12, 0.1, 'triangle');
  },
  T: at => { // 三角铁：高频泛音长衰减
    for (const [ratio, peak] of [[1, 0.28], [2.76, 0.12], [5.4, 0.06]]) {
      sfxTone(at, 2600 * ratio, 2600 * ratio, peak, 0.85);
    }
  },
};

// 播放头经过选中声部的音符时触发音效；首次进入、回退或大幅跳转时重新定位，
// 不补发积压音符。偏移按音频时钟计算，确保与伴奏对齐。
function updateSfx(tick, loaded) {
  const part = score.parts.find(p => p.id === soloPartId);
  const voice = part && sfxEnabled ? sfxVoices[part.id] : undefined;
  if (!voice || !loaded || audio.paused || tick < 0 || tick >= score.endTick) {
    lastTickValid = false;
    return;
  }
  const at = Math.max(0, tick);
  if (!lastTickValid || at < lastTick - 0.5 || at - lastTick > 24) {
    lastTick = at - 1e-4;
    lastTickValid = true;
  }
  const hits = noteTicksBetween(score, soloPartId, lastTick, at);
  if (hits.length) {
    sfxResume();
    if (sfxContext) {
      for (const hit of hits) {
        const delay = secondsAt(hit, score.timing) - audio.currentTime;
        voice(sfxContext.currentTime + Math.max(0, delay));
      }
    }
  }
  lastTick = at;
}

function draw(tick) {
  const { width, height } = tracks.getBoundingClientRect();
  if (!width || !height) return;
  const ratio = window.devicePixelRatio || 1;
  const pixelWidth = Math.round(width * ratio);
  const pixelHeight = Math.round(height * ratio);
  if (tracks.width !== pixelWidth || tracks.height !== pixelHeight) {
    tracks.width = pixelWidth;
    tracks.height = pixelHeight;
  }
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  const labelWidth = Math.min(145, width * 0.3);
  const guide = labelWidth + 22;
  const beatWidth = Math.max(48, (width - guide) / 7);
  const rowHeight = (height - 30) / score.parts.length;
  const displayTick = Math.min(tick, score.endTick);
  const xAt = at => guide + (at - displayTick) / 12 * beatWidth;
  const first = Math.max(0, measureIndexAt(score, displayTick - 22 / beatWidth * 12) - 1);
  const last = Math.min(score.measures.length - 1, measureIndexAt(score, displayTick + (width - guide) / beatWidth * 12));

  const soloIndex = soloPartId ? score.parts.findIndex(part => part.id === soloPartId) : -1;
  for (const [row, part] of score.parts.entries()) {
    const top = 30 + row * rowHeight;
    const color = colors[row % colors.length];
    const dim = soloIndex >= 0 && row !== soloIndex;
    context.fillStyle = row % 2 ? '#f2f3e7' : '#f9f8ed';
    context.fillRect(0, top, width, rowHeight - 2);
    if (soloIndex === row) {
      context.globalAlpha = 0.1;
      context.fillStyle = color;
      context.fillRect(0, top, width, rowHeight - 2);
      context.globalAlpha = 1;
      context.fillStyle = color;
      context.fillRect(0, top, 4, rowHeight - 2);
    }
    context.globalAlpha = dim ? 0.25 : 1;
    context.fillStyle = color;
    context.font = 'bold 15px system-ui, sans-serif';
    context.textBaseline = 'middle';
    context.fillText(part.label, 14, top + rowHeight / 2, Math.max(10, labelWidth - 20));
    context.globalAlpha = 1;
  }

  context.save();
  context.beginPath();
  context.rect(labelWidth, 0, width - labelWidth, height);
  context.clip();
  for (let index = first; index <= last; index++) {
    const bar = score.measures[index];
    const start = score.measureStarts[index];
    const ticks = score.measureTicks[index];
    const beatCount = Math.ceil(ticks / 12 - 1e-9);
    for (let beat = 0; beat < beatCount; beat++) {
      const x = xAt(start + beat * 12);
      context.fillStyle = beat ? '#e0e4d6' : '#a4b6a6';
      context.fillRect(x, 25, beat ? 1 : 2, height - 25);
      if (beat === 0) {
        context.fillStyle = '#52645a';
        context.font = '13px system-ui, sans-serif';
        context.textBaseline = 'middle';
        context.fillText(String(index + 1), x + 5, 14);
      }
    }
    for (const [row, part] of score.parts.entries()) {
      const groups = bar.patterns.get(part.id) || [];
      const y = 30 + (row + 0.5) * rowHeight;
      context.globalAlpha = soloIndex >= 0 && row !== soloIndex ? 0.25 : 1;
      for (const [beat, group] of groups.entries()) {
        if (beat * 12 >= ticks - 1e-9) break;
        for (let slot = 0; slot < group.length; slot++) {
          const symbol = group[slot];
          if (symbol === '-') continue;
          const at = start + 12 * (beat + slot / group.length);
          if (at >= start + ticks - 1e-9) continue;
          const near = Math.abs(at - tick) <= Math.min(1.35, 5 / group.length);
          const radius = Math.min(symbol === 'X' ? 12 : 8, beatWidth / group.length * 0.42, rowHeight * 0.28);
          context.beginPath();
          context.fillStyle = colors[row % colors.length];
          if (near) {
            context.shadowColor = context.fillStyle;
            context.shadowBlur = 14;
          }
          context.arc(xAt(at), y, radius * (near ? 1.25 : 1), 0, Math.PI * 2);
          context.fill();
          context.shadowBlur = 0;
        }
      }
      context.globalAlpha = 1;
    }
  }
  context.fillStyle = '#285d48';
  context.globalAlpha = 0.65;
  context.fillRect(guide - 1, 24, 2, height - 24);
  context.restore();

  if (soloIndex >= 0 && tick < score.endTick) {
    const state = partStateAt(score, soloPartId, tick);
    if (!state.playing && state.beatsLeft !== null) {
      const top = 30 + soloIndex * rowHeight;
      const color = state.beatsLeft <= 1 ? '#b77527' : colors[soloIndex % colors.length];
      const text = `还有 ${state.beatsLeft} 拍`;
      context.font = 'bold 12px system-ui, sans-serif';
      context.textBaseline = 'middle';
      const badgeWidth = Math.min(context.measureText(text).width + 18, labelWidth - 12);
      const badgeHeight = 19;
      const badgeX = 9;
      const badgeY = top + rowHeight - badgeHeight - 5;
      context.beginPath();
      context.moveTo(badgeX + 5, badgeY);
      context.lineTo(badgeX + badgeWidth - 5, badgeY);
      context.quadraticCurveTo(badgeX + badgeWidth, badgeY, badgeX + badgeWidth, badgeY + 5);
      context.lineTo(badgeX + badgeWidth, badgeY + badgeHeight - 5);
      context.quadraticCurveTo(badgeX + badgeWidth, badgeY + badgeHeight, badgeX + badgeWidth - 5, badgeY + badgeHeight);
      context.lineTo(badgeX + 5, badgeY + badgeHeight);
      context.quadraticCurveTo(badgeX, badgeY + badgeHeight, badgeX, badgeY + badgeHeight - 5);
      context.lineTo(badgeX, badgeY + 5);
      context.quadraticCurveTo(badgeX, badgeY, badgeX + 5, badgeY);
      context.closePath();
      context.globalAlpha = 0.18;
      context.fillStyle = color;
      context.fill();
      context.globalAlpha = 1;
      context.fillStyle = color;
      context.textAlign = 'left';
      context.fillText(text, badgeX + 9, badgeY + badgeHeight / 2 + 0.5, badgeWidth - 14);
    }
  }
}

function renderWaveLayer(width, height, ratio, pxPerSecond) {
  const pixelWidth = Math.round(width * ratio);
  const pixelHeight = Math.round(height * ratio);
  if (waveLayer.width !== pixelWidth || waveLayer.height !== pixelHeight) {
    waveLayer.width = pixelWidth;
    waveLayer.height = pixelHeight;
  }
  const context = waveLayerContext;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  context.fillStyle = '#f9f8ed';
  context.fillRect(0, 0, width, height);
  if (score?.timing) {
    const viewStartTick = tickAt(waveView.start, score.timing);
    const viewEndTick = tickAt(waveView.end, score.timing);
    const firstMeasure = Math.max(0, measureIndexAt(score, viewStartTick) - 1);
    const lastMeasure = Math.min(score.measures.length - 1, measureIndexAt(score, viewEndTick));
    for (let index = firstMeasure; index <= lastMeasure; index++) {
      const startTick = score.measureStarts[index];
      const ticks = score.measureTicks[index];
      // 拍线按每小节自身的起点绘制，半小节不会让后续拍线与谱面错位。
      const beatCount = Math.ceil(ticks / 12 - 1e-9);
      for (let beat = 1; beat < beatCount; beat++) {
        const at = startTick + beat * 12;
        const beatStart = secondsAt(at, score.timing);
        const beatPixels = (secondsAt(at + 12, score.timing) - beatStart) * pxPerSecond;
        if (beatPixels < 6) continue;
        const x = Math.round((beatStart - waveView.start) * pxPerSecond) + 0.5;
        context.strokeStyle = 'rgba(35, 92, 71, 0.14)';
        context.lineWidth = 1;
        context.beginPath();
        context.moveTo(x, 20);
        context.lineTo(x, height);
        context.stroke();
      }
      const start = secondsAt(startTick, score.timing);
      const measurePixels = (secondsAt(startTick + ticks, score.timing) - start) * pxPerSecond;
      if (measurePixels < 10) continue;
      const x = Math.round((start - waveView.start) * pxPerSecond) + 0.5;
      context.strokeStyle = 'rgba(35, 92, 71, 0.42)';
      context.lineWidth = 1.5;
      context.beginPath();
      context.moveTo(x, 14);
      context.lineTo(x, height);
      context.stroke();
      if (measurePixels >= 26) {
        context.fillStyle = 'rgba(35, 92, 71, 0.62)';
        context.font = '11px system-ui, sans-serif';
        context.textBaseline = 'top';
        context.fillText(String(index + 1), x + 3, 2);
      }
    }
  }
  const { peaks, rate, count } = waveData;
  const mid = height / 2;
  const amplitude = mid - 5;
  context.fillStyle = '#7d9d8b';
  for (let x = 0; x < width; x++) {
    let from = Math.floor((waveView.start + x / pxPerSecond) * rate);
    let to = Math.ceil((waveView.start + (x + 1) / pxPerSecond) * rate);
    from = Math.max(0, Math.min(count - 1, from));
    to = Math.max(from + 1, Math.min(count, to));
    let low = 0;
    let high = 0;
    for (let bin = from; bin < to; bin++) {
      if (peaks[bin * 2] < low) low = peaks[bin * 2];
      if (peaks[bin * 2 + 1] > high) high = peaks[bin * 2 + 1];
    }
    const top = mid - high * amplitude;
    const bottom = mid - low * amplitude;
    context.fillRect(x, top, 1, Math.max(1, bottom - top));
  }
}

function drawWave() {
  const { width, height } = ui.wave.getBoundingClientRect();
  if (!width || !height) return;
  const ratio = window.devicePixelRatio || 1;
  const pixelWidth = Math.round(width * ratio);
  const pixelHeight = Math.round(height * ratio);
  if (ui.wave.width !== pixelWidth || ui.wave.height !== pixelHeight) {
    ui.wave.width = pixelWidth;
    ui.wave.height = pixelHeight;
  }
  waveContext.setTransform(ratio, 0, 0, ratio, 0, 0);
  waveContext.clearRect(0, 0, width, height);
  waveContext.fillStyle = '#f9f8ed';
  waveContext.fillRect(0, 0, width, height);
  if (!waveData) {
    waveContext.fillStyle = '#8a9a90';
    waveContext.font = '13px system-ui, sans-serif';
    waveContext.textAlign = 'center';
    waveContext.textBaseline = 'middle';
    waveContext.fillText(mediaFile ? '正在读取波形…' : '选择录音后显示波形', width / 2, height / 2);
    return;
  }
  const pxPerSecond = width / viewSpan();
  const signature = [waveVersion, waveView.start, waveView.end, timingEpoch, score?.beats, width, height, ratio].join('|');
  if (signature !== waveSignatureCache) {
    renderWaveLayer(width, height, ratio, pxPerSecond);
    waveSignatureCache = signature;
  }
  waveContext.drawImage(waveLayer, 0, 0, width, height);
  const offsetX = (score.offset - waveView.start) * pxPerSecond;
  if (offsetX >= -2 && offsetX <= width + 2) {
    waveContext.fillStyle = '#235c47';
    waveContext.fillRect(offsetX - 1, 0, 2, height);
    waveContext.beginPath();
    waveContext.moveTo(offsetX + 1, 0);
    waveContext.lineTo(offsetX + 10, 5);
    waveContext.lineTo(offsetX + 1, 10);
    waveContext.closePath();
    waveContext.fill();
  }
  const playX = (audio.currentTime - waveView.start) * pxPerSecond;
  if (Number.isFinite(playX) && playX >= 0 && playX <= width) {
    waveContext.fillStyle = '#c2562e';
    waveContext.fillRect(playX - 1, 0, 2, height);
  }
}

function setWaveView(start, end) {
  if (!waveData) return;
  const duration = waveData.duration;
  const span = Math.min(duration, Math.max(WAVE_MIN_SPAN, end - start));
  const from = Math.min(Math.max(0, start), Math.max(0, duration - span));
  waveView = { start: from, end: from + span };
  waveSignatureCache = '';
  drawWave();
}

function zoomWave(factor, anchorTime) {
  if (!waveData) return;
  const span = viewSpan();
  const anchor = Math.min(waveView.end, Math.max(waveView.start,
    Number.isFinite(anchorTime) ? anchorTime : (waveView.start + waveView.end) / 2));
  const nextSpan = Math.min(waveData.duration, Math.max(WAVE_MIN_SPAN, span / factor));
  const keep = (anchor - waveView.start) / span;
  setWaveView(anchor - nextSpan * keep, anchor - nextSpan * keep + nextSpan);
}

function syncSoloButtons() {
  for (const [index, button] of soloButtons.entries()) {
    const id = index === 0 ? null : score.parts[index - 1].id;
    const active = id === soloPartId;
    button.setAttribute('aria-pressed', String(active));
    button.classList.toggle('active', active);
  }
}

function buildSoloControls() {
  if (soloPartId && !score.parts.some(part => part.id === soloPartId)) soloPartId = null;
  const choices = [{ id: null, label: '全声部' }, ...score.parts.map(part => ({ id: part.id, label: part.label }))];
  soloButtons = choices.map(({ id, label }) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', () => {
      soloPartId = id;
      lastTickValid = false;
      sfxResume();
      syncSoloButtons();
      refresh();
    });
    return button;
  });
  ui.soloParts.replaceChildren(...soloButtons);
  syncSoloButtons();
}

function updateSoloStatus(tick) {
  const part = score.parts.find(item => item.id === soloPartId);
  if (!part) {
    ui.soloStatus.classList.remove('counting', 'playing');
    ui.soloCount.textContent = '';
    ui.soloHint.textContent = sfxEnabled ? '选择声部后播放打击乐音效' : '';
    return;
  }
  const state = partStateAt(score, soloPartId, tick);
  ui.soloStatus.classList.toggle('counting', !state.playing && state.beatsLeft !== null && tick < score.endTick);
  ui.soloStatus.classList.toggle('playing', state.playing);
  if (tick >= score.endTick) {
    ui.soloCount.textContent = '';
    ui.soloHint.textContent = `${part.label} · 谱面结束`;
    return;
  }
  if (state.playing) {
    ui.soloCount.textContent = '♪';
    ui.soloHint.textContent = `${part.label} · 正在演奏`;
  } else if (state.beatsLeft !== null) {
    ui.soloCount.textContent = String(state.beatsLeft);
    ui.soloHint.textContent = `拍后开始 · ${part.label}`;
  } else {
    ui.soloCount.textContent = '';
    ui.soloHint.textContent = `${part.label} · 本曲无音符`;
  }
}

function refresh() {
  if (!score) return;
  const loaded = ready();
  const seconds = audio.currentTime;
  const rawTick = tickAt(seconds, score.timing);
  const tick = Math.abs(rawTick - Math.round(rawTick)) < 1e-7 ? Math.round(rawTick) : rawTick;
  const bar = score.measures.length ? measureIndexAt(score, Math.max(0, tick)) : 0;
  const beat = Math.floor((Math.max(tick, 0) - (score.measureStarts[bar] ?? 0)) / 12) + 1;
  ui.position.textContent = !loaded ? '等待录音' : tick < 0 ? '准备' : tick >= score.endTick
    ? '谱面结束' : `第 ${bar + 1} 小节 · 第 ${beat} 拍`;
  ui.play.textContent = audio.paused ? '播放' : '暂停';
  for (const element of [ui.play, ui.restart, ui.seek, ui.mark]) element.disabled = !loaded;
  ui.seek.max = loaded ? audio.duration : 0;
  ui.seek.value = loaded ? seconds : 0;
  ui.time.value = loaded ? `${format(seconds)} / ${format(audio.duration)} 秒` : '0.000 / — 秒';
  ui.mediaStatus.textContent = !mediaFile ? '选择本地音频（MP3、WAV、OGG、M4A）开始测试。'
    : audio.error ? `无法播放「${mediaFile.name}」，请检查音频格式或换一个文件。`
    : !loaded ? `正在读取「${mediaFile.name}」…`
    : score.offset >= audio.duration ? `「${mediaFile.name}」 · 首拍超出录音时长，请调整首拍秒数。`
    : audio.ended && audio.duration < endSeconds() ? `录音已结束，可用音频 ${format(audio.duration)} 秒，谱尾在 ${format(endSeconds())} 秒。`
    : mediaFile.name;

  const active = tick < 0 ? -1 : score.segments.findLastIndex(segment => segment.startTick <= tick);
  if (document.activeElement !== ui.bpm) {
    const scope = tempoTargetAt(score, tick);
    const shown = bpmAt(score, tick);
    if (ui.bpm.valueAsNumber !== shown) ui.bpm.value = shown;
    const label = !scope ? '全局' : `${scope.kind} ${scope.name}`;
    if (ui.bpmTarget && ui.bpmTarget.textContent !== label) ui.bpmTarget.textContent = label;
  }
  for (const [index, button] of segmentButtons.entries()) {
    const target = secondsAt(score.segments[index].startTick, score.timing);
    button.disabled = !loaded || target >= audio.duration;
    button.setAttribute('aria-current', String(index === active && loaded));
    button.title = loaded ? `第 ${score.segments[index].startMeasure + 1} 小节 · ${format(target)} 秒` : '请先选择录音';
  }
  if (waveData && !audio.paused && !audio.seeking) {
    const span = viewSpan();
    if (seconds < waveView.start || seconds > waveView.end) {
      const start = Math.min(Math.max(0, seconds - span / 2), Math.max(0, waveData.duration - span));
      waveView = { start, end: start + span };
      waveSignatureCache = '';
    }
  }
  const displayTick = loaded ? tick : 0;
  updateSfx(tick, loaded);
  updateSoloStatus(displayTick);
  draw(displayTick);
  drawWave();
}

function follow() {
  frame = undefined;
  refresh();
  if (!audio.paused) frame = requestAnimationFrame(follow);
}

function seekTo(seconds) {
  if (ready()) {
    audio.currentTime = Math.min(audio.duration, Math.max(0, seconds));
  }
  refresh();
}

function loadScore(text) {
  let compiled;
  try {
    compiled = compile(text);
  } catch (error) {
    ui.scoreStatus.textContent = error.message;
    return false;
  }
  audio.pause();
  score = compiled;
  timingEpoch++;
  source.value = text;
  ui.calStatus.textContent = '';
  ui.title.textContent = score.title;
  ui.summary.textContent = `${score.meter} 拍 · ${score.measures.length} 小节`;
  ui.expectedAudio.textContent = score.audioName ? `谱面伴奏文件 · ${score.audioName}` : '';
  ui.bpm.value = bpmAt(score, 0);
  ui.offset.value = score.offset;
  tracks.style.setProperty('--track-height', `${Math.max(210, score.parts.length * 63 + 30)}px`);
  const counts = new Map();
  for (const segment of score.segments) counts.set(segment.name, segment.occurrence);
  segmentButtons = score.segments.map(segment => {
    const button = document.createElement('button');
    const suffix = String(segment.occurrence).replace(/\d/g, digit => subscripts[Number(digit)]);
    button.textContent = segment.name + (counts.get(segment.name) > 1 ? suffix : '');
    button.addEventListener('click', () => seekTo(secondsAt(segment.startTick, score.timing)));
    return button;
  });
  ui.segments.replaceChildren(...segmentButtons);
  buildSoloControls();
  ui.scoreStatus.textContent = '乐谱已应用';
  refresh();
  return true;
}

function calibrate(field, input, value) {
  const isBpm = field === '速度';
  if (!isBpm) value = Math.round(value * 1000) / 1000;
  const valid = Number.isFinite(value) && (isBpm ? value > 0 : value >= 0 && (!ready() || value < audio.duration));
  if (!valid) {
    ui.calStatus.textContent = isBpm ? 'BPM 须为正数。' : '首拍须为非负秒数，并早于录音结束。';
    input.value = isBpm ? bpmAt(score, tickAt(audio.currentTime, score.timing)) : score.offset;
    return undefined;
  }
  if (!isBpm) {
    score.offset = value;
    input.value = value;
    source.value = updateField(source.value, '起始时间', value);
    rebuildTempo(score);
    timingEpoch++;
    ui.calStatus.textContent = '已更新文本乐谱。';
    refresh();
    return '首拍';
  }
  const tick = tickAt(audio.currentTime, score.timing);
  const target = tick >= 0 ? tempoTargetAt(score, tick) : undefined;
  if (target && score.barNames.has(target.name) && score.sectionNames.has(target.name)) {
    ui.calStatus.textContent = `无法单独设置「${target.name}」的速度：已有同名小节与乐段。`;
    input.value = bpmAt(score, tick);
    return undefined;
  }
  let label = '全局速度';
  if (target) {
    const entry = score.tempos.get(target.name) ?? {};
    entry.bpm = value;
    score.tempos.set(target.name, entry);
    source.value = updateTempo(source.value, target.name, value);
    label = `${target.kind} ${target.name}`;
    ui.calStatus.textContent = `已更新${label}的速度。`;
  } else {
    score.bpm = value;
    source.value = updateField(source.value, '速度', value);
    ui.calStatus.textContent = '已更新全局速度。';
  }
  rebuildTempo(score);
  timingEpoch++;
  input.value = value;
  refresh();
  return label;
}

ui.bpm.addEventListener('change', () => calibrate('速度', ui.bpm, ui.bpm.valueAsNumber));
ui.offset.addEventListener('change', () => calibrate('起始时间', ui.offset, ui.offset.valueAsNumber));
ui.mark.addEventListener('click', () => calibrate('起始时间', ui.offset, audio.currentTime));
for (const [button, delta] of [[ui.earlier, -0.01], [ui.later, 0.01]]) {
  button.addEventListener('click', () => {
    const offset = Math.max(0, Math.round((score.offset + delta) * 1e6) / 1e6);
    calibrate('起始时间', ui.offset, offset);
  });
}

function tapBpm() {
  if (taps.length < 2) return undefined;
  const span = taps[taps.length - 1] - taps[0];
  return span > 0 ? 60 * (taps.length - 1) * 1000 / span : undefined;
}

function updateTap() {
  const bpm = tapBpm();
  ui.resetTap.disabled = !taps.length;
  ui.applyTap.disabled = bpm === undefined;
  ui.tapStatus.textContent = bpm === undefined
    ? (taps.length ? '再敲一次即可计算平均间隔。' : '跟随音乐连续敲击，按平均间隔计算 BPM。')
    : `已敲击 ${taps.length} 次 · 平均 ${bpm.toFixed(2)} BPM`;
}

ui.tap.addEventListener('click', () => {
  const now = performance.now();
  if (taps.length && now - taps[taps.length - 1] > 3500) taps = [];
  taps.push(now);
  updateTap();
});
ui.resetTap.addEventListener('click', () => {
  taps = [];
  updateTap();
});
ui.applyTap.addEventListener('click', () => {
  const bpm = tapBpm();
  if (bpm === undefined) return;
  const label = calibrate('速度', ui.bpm, Number(bpm.toFixed(2)));
  ui.tapStatus.textContent = `已应用 ${bpm.toFixed(2)} BPM${label ? `（${label}）` : ''}。继续敲击可重新测量。`;
  taps = [];
  ui.resetTap.disabled = true;
  ui.applyTap.disabled = true;
});

ui.zoomIn.addEventListener('click', () => zoomWave(1.6));
ui.zoomOut.addEventListener('click', () => zoomWave(1 / 1.6));
ui.zoomFit.addEventListener('click', () => { if (waveData) setWaveView(0, waveData.duration); });
ui.wave.addEventListener('wheel', event => {
  if (!waveData) return;
  event.preventDefault();
  zoomWave(event.deltaY < 0 ? 1.5 : 1 / 1.5, waveTimeAt(event.clientX));
}, { passive: false });
ui.wave.addEventListener('pointerdown', event => {
  if (!waveData) return;
  ui.wave.setPointerCapture(event.pointerId);
  wavePointer = { id: event.pointerId, x: event.clientX, start: waveView.start, end: waveView.end, moved: false };
});
ui.wave.addEventListener('pointermove', event => {
  if (!wavePointer || event.pointerId !== wavePointer.id) return;
  if (!wavePointer.moved && Math.abs(event.clientX - wavePointer.x) > 3) wavePointer.moved = true;
  if (!wavePointer.moved) return;
  const rect = ui.wave.getBoundingClientRect();
  const span = wavePointer.end - wavePointer.start;
  const shift = (event.clientX - wavePointer.x) / Math.max(1, rect.width) * span;
  const start = Math.min(Math.max(0, wavePointer.start - shift), Math.max(0, waveData.duration - span));
  waveView = { start, end: start + span };
  waveSignatureCache = '';
  drawWave();
});
ui.wave.addEventListener('pointerup', event => {
  if (!wavePointer || event.pointerId !== wavePointer.id) return;
  const dragged = wavePointer.moved;
  wavePointer = undefined;
  if (!dragged) seekTo(waveTimeAt(event.clientX));
});
ui.wave.addEventListener('pointercancel', () => { wavePointer = undefined; });
ui.wave.addEventListener('dblclick', event => {
  if (!waveData) return;
  calibrate('起始时间', ui.offset, Math.max(0, waveTimeAt(event.clientX)));
});

function useMedia(name, url) {
  audio.pause();
  ui.calStatus.textContent = '';
  const previousUrl = mediaUrl;
  mediaFile = { name };
  mediaUrl = url;
  audio.src = url;
  if (previousUrl && previousUrl.startsWith('blob:')) URL.revokeObjectURL(previousUrl);
  score.audioName = name.replace(/[#\r\n]/g, ' ');
  source.value = updateField(source.value, '伴奏', score.audioName);
  ui.expectedAudio.textContent = `谱面伴奏文件 · ${score.audioName}`;
  refresh();
}

ui.audioFile.addEventListener('change', () => {
  const file = ui.audioFile.files[0];
  if (!file) return;
  useMedia(file.name, URL.createObjectURL(file));
  void loadWave(file);
});
for (const event of ['loadedmetadata', 'durationchange', 'loadstart', 'timeupdate', 'seeking', 'seeked', 'pause', 'ended', 'error']) {
  audio.addEventListener(event, refresh);
}
audio.addEventListener('play', () => {
  if (frame === undefined) frame = requestAnimationFrame(follow);
  refresh();
});

async function play() {
  sfxResume();
  try {
    await audio.play();
  } catch (error) {
    if (error.name !== 'AbortError') ui.mediaStatus.textContent = '无法开始播放，请重新选择录音。';
  }
}
ui.play.addEventListener('click', () => {
  if (!audio.paused) {
    audio.pause();
    return;
  }
  if (audio.ended || audio.currentTime >= audio.duration - 1e-7) seekTo(0);
  void play();
});
ui.restart.addEventListener('click', () => {
  seekTo(0);
  void play();
});
ui.seek.addEventListener('input', () => seekTo(ui.seek.valueAsNumber));
ui.volume.addEventListener('input', () => { audio.volume = ui.volume.valueAsNumber; });
ui.sfxVolume.addEventListener('input', () => {
  if (sfxMaster) sfxMaster.gain.value = ui.sfxVolume.valueAsNumber;
});
ui.sfxToggle.addEventListener('click', () => {
  sfxEnabled = !sfxEnabled;
  ui.sfxToggle.setAttribute('aria-pressed', String(sfxEnabled));
  ui.sfxToggle.textContent = sfxEnabled ? '🔊 打击乐音效' : '🔇 音效已关';
  lastTickValid = false;
  if (sfxEnabled) sfxResume();
});
ui.sfxPreview.addEventListener('click', () => {
  const part = score.parts.find(p => p.id === soloPartId);
  const voice = part ? sfxVoices[part.id] : undefined;
  if (!voice) {
    ui.soloHint.textContent = '请先选择一个打击乐声部';
    return;
  }
  sfxResume();
  if (sfxContext) voice(sfxContext.currentTime + 0.01);
});
ui.project.addEventListener('click', () => {
  const active = document.body.classList.toggle('project');
  ui.project.setAttribute('aria-pressed', String(active));
  ui.project.textContent = active ? '退出投影' : '课堂投影';
  refresh();
});
new ResizeObserver(refresh).observe(tracks);
new ResizeObserver(() => { waveSignatureCache = ''; drawWave(); }).observe(ui.wave);
ui.compile.addEventListener('click', () => loadScore(source.value));
source.addEventListener('input', () => { ui.scoreStatus.textContent = '有未应用的修改'; });
ui.scoreFile.addEventListener('change', async () => {
  const file = ui.scoreFile.files[0];
  if (!file) return;
  ui.scoreFile.value = '';
  const request = ++scoreFileRequest;
  try {
    const text = await file.text();
    if (request === scoreFileRequest) {
      source.value = text;
      loadScore(text);
    }
  } catch {
    if (request === scoreFileRequest) ui.scoreStatus.textContent = '无法读取谱文件。';
  }
});
ui.save.addEventListener('click', () => {
  let parsed;
  try {
    parsed = compile(source.value);
  } catch (error) {
    ui.scoreStatus.textContent = error.message;
    return;
  }
  const url = URL.createObjectURL(new Blob([source.value], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${parsed.title.replace(/[\\/:*?"<>|]/g, '_')}.orff`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
loadScore(example);

// 线上静态托管可能不支持 HTTP Range，直接指向远程音频时浏览器无法定位播放头。
// 先把默认录音完整取回并转成 blob: URL（可任意跳转），同一份数据也用于波形。
(async () => {
  let blob;
  for (let attempt = 0; attempt < 2 && !blob; attempt++) {
    try {
      const response = await fetch(defaultMedia.url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      blob = await response.blob();
    } catch {
      if (!attempt) await new Promise(resolve => setTimeout(resolve, 600));
    }
  }
  if (mediaFile && mediaFile.name !== defaultMedia.name) return;
  if (blob) {
    useMedia(defaultMedia.name, URL.createObjectURL(blob));
    void loadWave(blob);
  } else {
    // 取回失败时仍尽量给出可播放的音频，但此路径下部分浏览器无法跳转。
    useMedia(defaultMedia.name, defaultMedia.url);
    void loadWave(defaultMedia.url);
    ui.mediaStatus.textContent = '默认录音加载失败，可点乐段试试；若无法跳转请刷新重试。';
  }
})();
