import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

const FILLER_REGEX = /\b(?:um+|uh+|er+|ah+|hmm+|you know|sort of|kind of|i mean|basically|literally|actually)\b[,.]?/gi;

export function parseTimecodeToMs(tc) {
  const s = String(tc || '').trim().replace(',', '.');
  const parts = s.split(':');
  if (parts.length === 3) {
    const [h, m, sec] = parts.map(Number);
    return Math.round((h * 3600 + m * 60 + sec) * 1000);
  }
  if (parts.length === 2) {
    const [m, sec] = parts.map(Number);
    return Math.round((m * 60 + sec) * 1000);
  }
  throw new Error(`Invalid subtitle timecode: "${tc}"`);
}

export function formatMsToSrt(ms) {
  const safe = Math.max(0, Math.round(ms));
  const h = Math.floor(safe / 3600000);
  const m = Math.floor((safe % 3600000) / 60000);
  const s = Math.floor((safe % 60000) / 1000);
  const rem = safe % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(rem).padStart(3, '0')}`;
}

export function formatMsToAss(ms) {
  const safe = Math.max(0, Math.round(ms));
  const h = Math.floor(safe / 3600000);
  const m = Math.floor((safe % 3600000) / 60000);
  const s = Math.floor((safe % 60000) / 1000);
  const cs = Math.floor((safe % 1000) / 10);
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

export function formatMsToYoutube(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function loadSubtitleSource({ filePath, subtitleText }) {
  if (subtitleText && typeof subtitleText === 'string') {
    return { raw: subtitleText, source: 'inline' };
  }
  if (!filePath) {
    throw new Error('Provide either filePath or subtitleText.');
  }
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs)) throw new Error(`Subtitle file not found: ${abs}`);
  return { raw: fs.readFileSync(abs, 'utf8'), source: abs };
}

export function parseSubtitles(rawText) {
  const normalized = String(rawText || '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');

  const blocks = normalized.split(/\n{2,}/);
  const cues = [];
  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (!lines.length) continue;
    if (/^WEBVTT/i.test(lines[0]) || /^NOTE\b/i.test(lines[0])) continue;

    const timeIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeIdx === -1) continue;
    const match = lines[timeIdx].match(/(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3})\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{3})/);
    if (!match) continue;

    const startMs = parseTimecodeToMs(match[1]);
    const endMs = parseTimecodeToMs(match[2]);
    const text = lines
      .slice(timeIdx + 1)
      .join(' ')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (!text) continue;
    cues.push({
      index: cues.length + 1,
      startMs,
      endMs: Math.max(endMs, startMs + 100),
      text,
    });
  }
  return cues;
}

export function parseCleanSrt(options = {}) {
  const { raw, source } = loadSubtitleSource(options);
  const cues = parseSubtitles(raw);
  if (!cues.length) throw new Error('No valid SRT/VTT cues found.');

  const removeFillers = options.removeFillers !== false;
  const wpm = Number(options.wpm || 155);

  let transcript = cues.map((c) => c.text).join(' ');
  if (removeFillers) {
    transcript = transcript.replace(FILLER_REGEX, ' ');
  }
  transcript = transcript
    .replace(/\s+([,.;!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();

  const words = transcript.split(/\s+/).filter(Boolean);
  const durationSec = Number(((cues[cues.length - 1].endMs - cues[0].startMs) / 1000).toFixed(2));

  return {
    source,
    cueCount: cues.length,
    wordCount: words.length,
    charCount: transcript.length,
    subtitleSpanSec: durationSec,
    estimatedSpokenMin: Number((words.length / wpm).toFixed(2)),
    removeFillers,
    transcript,
  };
}

export function findShortHooks(options = {}) {
  const { raw, source } = loadSubtitleSource(options);
  const cues = parseSubtitles(raw);
  if (!cues.length) throw new Error('No valid SRT/VTT cues found.');

  const minSec = Number(options.minSec || 25);
  const maxSec = Number(options.maxSec || 60);
  const maxClips = Number(options.maxClips || 5);

  const HOOK_WORDS = /\b(why|stop|never|mistake|secret|truth|nobody|problem|cost|double|save|hack|warning|first|most|million|percent|\d+%|\$\d+)\b/gi;
  const candidates = [];

  for (let i = 0; i < cues.length; i++) {
    const startMs = cues[i].startMs;
    const windowCues = [];
    for (let j = i; j < cues.length; j++) {
      windowCues.push(cues[j]);
      const durSec = (cues[j].endMs - startMs) / 1000;
      if (durSec < minSec) continue;
      if (durSec > maxSec) break;

      const fullText = windowCues.map((c) => c.text).join(' ');
      const words = fullText.split(/\s+/).filter(Boolean);
      const wpm = (words.length / durSec) * 60;
      const hookHits = (fullText.match(HOOK_WORDS) || []).length;
      const hasQuestion = /\?/.test(windowCues.slice(0, 2).map((c) => c.text).join(' '));
      const cleanEnding = /[.!?]["']?$/.test(cues[j].text);

      // Score pacing (sweet spot 135-185 WPM), hook density, question opener, and clean sentence ending
      const paceScore = wpm >= 130 && wpm <= 190 ? 30 : Math.max(0, 20 - Math.abs(wpm - 155) / 5);
      const score = Number((paceScore + Math.min(35, hookHits * 8) + (hasQuestion ? 15 : 0) + (cleanEnding ? 15 : 0)).toFixed(1));

      candidates.push({
        startMs,
        endMs: cues[j].endMs,
        start: formatMsToSrt(startMs).replace(',', '.'),
        end: formatMsToSrt(cues[j].endMs).replace(',', '.'),
        durationSec: Number(durSec.toFixed(2)),
        wordCount: words.length,
        wpm: Math.round(wpm),
        score,
        opening3SecHook: words.slice(0, 10).join(' '),
        excerpt: fullText.slice(0, 240) + (fullText.length > 240 ? '...' : ''),
      });
    }
  }

  // Fallback for very short transcripts shorter than minSec
  if (!candidates.length) {
    const fullText = cues.map((c) => c.text).join(' ');
    const words = fullText.split(/\s+/).filter(Boolean);
    const durSec = Math.max(1, (cues[cues.length - 1].endMs - cues[0].startMs) / 1000);
    candidates.push({
      startMs: cues[0].startMs,
      endMs: cues[cues.length - 1].endMs,
      start: formatMsToSrt(cues[0].startMs).replace(',', '.'),
      end: formatMsToSrt(cues[cues.length - 1].endMs).replace(',', '.'),
      durationSec: Number(durSec.toFixed(2)),
      wordCount: words.length,
      wpm: Math.round((words.length / durSec) * 60),
      score: 50,
      opening3SecHook: words.slice(0, 10).join(' '),
      excerpt: fullText.slice(0, 240),
    });
  }

  candidates.sort((a, b) => b.score - a.score);

  // Pick top non-overlapping segments
  const picked = [];
  for (const c of candidates) {
    if (picked.length >= maxClips) break;
    const overlaps = picked.some((p) => !(c.endMs <= p.startMs || c.startMs >= p.endMs));
    if (!overlaps) {
      picked.push(c);
    }
  }
  picked.sort((a, b) => a.startMs - b.startMs);

  return {
    source,
    windowSpec: { minSec, maxSec, maxClips },
    clips: picked.map(({ startMs, endMs, ...rest }, idx) => ({
      clipId: `short_${String(idx + 1).padStart(2, '0')}`,
      ...rest,
    })),
  };
}

export function shiftSyncSubtitles({ filePath, outputPath, offsetMs }) {
  if (!filePath) throw new Error('filePath is required.');
  if (!Number.isFinite(Number(offsetMs))) throw new Error('offsetMs must be a finite number (e.g., -350 or 500).');
  const delta = Math.round(Number(offsetMs));
  const absIn = path.resolve(filePath);
  if (!fs.existsSync(absIn)) throw new Error(`Subtitle file not found: ${absIn}`);

  const cues = parseSubtitles(fs.readFileSync(absIn, 'utf8'));
  if (!cues.length) throw new Error('No valid SRT/VTT cues found.');

  const absOut = path.resolve(
    outputPath ||
      path.join(
        path.dirname(absIn),
        `${path.basename(absIn, path.extname(absIn))}_shifted_${delta >= 0 ? 'plus' : 'minus'}${Math.abs(delta)}ms.srt`
      )
  );
  if (fs.existsSync(absOut)) {
    throw new Error(`Refusing to overwrite existing subtitle file: ${absOut} (-n no-clobber policy).`);
  }
  fs.mkdirSync(path.dirname(absOut), { recursive: true });

  const srtOut = cues
    .map((c, idx) => {
      const s = Math.max(0, c.startMs + delta);
      const e = Math.max(s + 100, c.endMs + delta);
      return `${idx + 1}\n${formatMsToSrt(s)} --> ${formatMsToSrt(e)}\n${c.text}\n`;
    })
    .join('\n');

  fs.writeFileSync(absOut, srtOut, 'utf8');
  return {
    inputPath: absIn,
    outputPath: absOut,
    offsetMs: delta,
    cueCount: cues.length,
    firstCueAfter: formatMsToSrt(Math.max(0, cues[0].startMs + delta)),
  };
}

export function convertSrtToAssSafezone({
  filePath,
  subtitleText,
  outputPath,
  platform = 'strict',
  maxWordsPerCue = 4,
  fontName = 'Arial',
  fontSize = 68,
}) {
  const { raw, source } = loadSubtitleSource({ filePath, subtitleText });
  const cues = parseSubtitles(raw);
  if (!cues.length) throw new Error('No valid SRT/VTT cues found.');

  const marginsByPlatform = {
    strict: { marginV: 480, marginR: 190, marginL: 50 },
    tiktok: { marginV: 475, marginR: 190, marginL: 50 },
    shorts: { marginV: 440, marginR: 180, marginL: 50 },
    reels: { marginV: 460, marginR: 170, marginL: 50 },
  };
  const m = marginsByPlatform[String(platform).toLowerCase()];
  if (!m) throw new Error(`Unknown platform "${platform}". Use strict, tiktok, shorts, or reels.`);

  const header = `[Script Info]
Title: ShortsCutAI 9:16 Safe-Zone Captions (${platform})
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: SafeCaption,${fontName},${fontSize},&H00FFFFFF,&H0000FFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,4,2,2,${m.marginL},${m.marginR},${m.marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const dialogueLines = [];
  const limit = Math.max(1, Number(maxWordsPerCue || 4));
  for (const cue of cues) {
    const words = cue.text.split(/\s+/).filter(Boolean);
    if (words.length <= limit) {
      dialogueLines.push(
        `Dialogue: 0,${formatMsToAss(cue.startMs)},${formatMsToAss(cue.endMs)},SafeCaption,,0,0,0,,${cue.text.replace(/\n/g, ' ')}`
      );
      continue;
    }
    const groups = [];
    for (let i = 0; i < words.length; i += limit) {
      groups.push(words.slice(i, i + limit).join(' '));
    }
    const span = cue.endMs - cue.startMs;
    const step = span / groups.length;
    groups.forEach((g, idx) => {
      const s = cue.startMs + step * idx;
      const e = idx === groups.length - 1 ? cue.endMs : cue.startMs + step * (idx + 1);
      dialogueLines.push(`Dialogue: 0,${formatMsToAss(s)},${formatMsToAss(e)},SafeCaption,,0,0,0,,${g}`);
    });
  }

  const assContent = header + dialogueLines.join('\n') + '\n';
  let writtenPath = null;
  if (outputPath) {
    const absOut = path.resolve(outputPath);
    if (fs.existsSync(absOut)) {
      throw new Error(`Refusing to overwrite existing ASS file: ${absOut} (-n no-clobber policy).`);
    }
    fs.mkdirSync(path.dirname(absOut), { recursive: true });
    fs.writeFileSync(absOut, assContent, 'utf8');
    writtenPath = absOut;
  }

  return {
    source,
    platform,
    canvas: '1080x1920',
    safeMarginsPx: m,
    inputCues: cues.length,
    outputDialogues: dialogueLines.length,
    outputPath: writtenPath,
    assPreview: writtenPath ? dialogueLines.slice(0, 5) : assContent,
  };
}

export function exportYoutubeChapters({ filePath, subtitleText, chapterCount = 5 }) {
  const { raw, source } = loadSubtitleSource({ filePath, subtitleText });
  const cues = parseSubtitles(raw);
  if (!cues.length) throw new Error('No valid SRT/VTT cues found.');

  const totalMs = cues[cues.length - 1].endMs;
  const count = Math.max(2, Math.min(20, Number(chapterCount || 5)));
  const stepMs = totalMs / count;
  const chapters = [];

  for (let k = 0; k < count; k++) {
    const targetMs = k === 0 ? 0 : k * stepMs;
    const cue = cues.find((c) => c.startMs >= targetMs) || cues[cues.length - 1];
    const snippet = cue.text
      .replace(/[^a-zA-Z0-9\s'-]/g, '')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 7)
      .join(' ');
    const ts = k === 0 ? '00:00' : formatMsToYoutube(cue.startMs);
    if (chapters.some((ch) => ch.timestamp === ts)) continue;
    chapters.push({
      timestamp: ts,
      title: k === 0 ? `Intro — ${snippet || 'Episode Opening'}` : snippet || `Chapter ${k + 1}`,
    });
  }

  const youtubeDescriptionBlock = chapters.map((c) => `${c.timestamp} ${c.title}`).join('\n');
  return {
    source,
    totalDuration: formatMsToYoutube(totalMs),
    chapterCount: chapters.length,
    chapters,
    youtubeDescriptionBlock,
  };
}

function measureLoudness(filePath, targetLufs, maxTruePeakDbtp) {
  const res = spawnSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-i', filePath,
      '-af', `loudnorm=I=${targetLufs}:TP=${maxTruePeakDbtp}:LRA=11:print_format=json`,
      '-f', 'null',
      '-',
    ],
    { encoding: 'utf8' }
  );
  if (res.error) throw res.error;
  const match = String(res.stderr || '').match(/\{\s*"input_i"\s*:[\s\S]*?\}/);
  if (!match) throw new Error(`Could not measure loudness for ${filePath}`);
  const m = JSON.parse(match[0]);
  return {
    integratedLufs: Number(m.input_i),
    truePeakDbtp: Number(m.input_tp),
    loudnessRangeLu: Number(m.input_lra),
    threshold: Number(m.input_thresh),
    targetOffset: Number(m.target_offset),
  };
}

export function masterPodcastAudio({ inputPath, outputPath, preset = 'podcast-stereo' }) {
  if (!inputPath) throw new Error('inputPath is required.');
  const absIn = path.resolve(inputPath);
  if (!fs.existsSync(absIn)) throw new Error(`Audio/video file not found: ${absIn}`);

  const presets = {
    'podcast-stereo': { targetLufs: -16.0, maxTp: -1.0 },
    'podcast-mono': { targetLufs: -19.0, maxTp: -1.0 },
    'youtube-shorts': { targetLufs: -14.0, maxTp: -1.0 },
  };
  const spec = presets[preset];
  if (!spec) throw new Error(`Unknown preset "${preset}". Use podcast-stereo (-16 LUFS), podcast-mono (-19 LUFS), or youtube-shorts (-14 LUFS).`);

  const absOut = path.resolve(
    outputPath ||
      path.join(
        path.dirname(absIn),
        `${path.basename(absIn, path.extname(absIn))}_${preset.replace('-', '_')}${path.extname(absIn) || '.mp3'}`
      )
  );
  if (fs.existsSync(absOut)) {
    throw new Error(`Refusing to overwrite existing file: ${absOut} (-n no-clobber policy).`);
  }
  fs.mkdirSync(path.dirname(absOut), { recursive: true });

  const before = measureLoudness(absIn, spec.targetLufs, spec.maxTp);
  const filter =
    `loudnorm=I=${spec.targetLufs}:TP=${spec.maxTp}:LRA=11:` +
    `measured_I=${before.integratedLufs}:measured_TP=${before.truePeakDbtp}:` +
    `measured_LRA=${before.loudnessRangeLu}:measured_thresh=${before.threshold}:` +
    `offset=${before.targetOffset}:linear=true`;

  const ext = path.extname(absOut).toLowerCase();
  const args = ['-hide_banner', '-n', '-i', absIn, '-af', filter, '-ar', '48000'];
  if (ext === '.wav') {
    args.push('-vn', '-c:a', 'pcm_s16le');
  } else if (ext === '.mp3') {
    args.push('-vn', '-c:a', 'libmp3lame', '-b:a', '192k');
  } else {
    args.push('-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart');
  }
  args.push(absOut);

  execFileSync('ffmpeg', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const after = measureLoudness(absOut, spec.targetLufs, spec.maxTp);
  const pass = Math.abs(after.integratedLufs - spec.targetLufs) <= 1.5 && after.truePeakDbtp <= spec.maxTp + 0.1;

  return {
    inputPath: absIn,
    outputPath: absOut,
    preset,
    targetLufs: spec.targetLufs,
    before,
    after,
    pass,
  };
}
