import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { callTool } from '../src/mcp-server.mjs';

const SAMPLE_SRT = `1
00:00:01,000 --> 00:00:09,000
Um, why do most podcasts waste 80 percent of their editing time? Because nobody fixes loudness first.

2
00:00:09,500 --> 00:00:19,500
Stop exporting raw tracks at minus 24 LUFS. Listeners turn up volume and then get blasted by the next show!

3
00:00:20,000 --> 00:00:31,000
The secret is two-pass FFmpeg loudnorm at minus 16 LUFS for stereo podcasts and minus 14 LUFS for YouTube Shorts.

4
00:00:32,000 --> 00:00:44,000
Next mistake: captions placed too low get hidden behind TikTok and YouTube Shorts buttons on mobile screens.

5
00:00:45,000 --> 00:00:58,000
Keep subtitles inside MarginV 480 and MarginR 190 so every viewer reads your hook cleanly on day one.
`;

test('all 6 podcast-srt-mcp tools execute end-to-end with real FFmpeg -16 LUFS mastering', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podcast-srt-mcp-e2e-'));
  const srtPath = path.join(tmpDir, 'episode.srt');
  const shiftedPath = path.join(tmpDir, 'episode_shifted.srt');
  const assPath = path.join(tmpDir, 'episode_9x16.ass');
  const rawWav = path.join(tmpDir, 'raw_podcast.wav');
  const masteredWav = path.join(tmpDir, 'mastered_podcast.wav');

  try {
    fs.writeFileSync(srtPath, SAMPLE_SRT, 'utf8');

    // 1. parse_clean_srt
    const cleaned = callTool('parse_clean_srt', { filePath: srtPath, removeFillers: true });
    assert.equal(cleaned.cueCount, 5);
    assert.ok(cleaned.wordCount > 60);
    assert.ok(!/^um\b/i.test(cleaned.transcript));

    // 2. find_short_hooks
    const hooks = callTool('find_short_hooks', { filePath: srtPath, minSec: 25, maxSec: 45, maxClips: 2 });
    assert.ok(hooks.clips.length >= 1);
    assert.ok(hooks.clips[0].score > 20);

    // 3. shift_sync_subtitles (-500ms) + no-clobber check
    const shifted = callTool('shift_sync_subtitles', { filePath: srtPath, outputPath: shiftedPath, offsetMs: -500 });
    assert.equal(shifted.firstCueAfter, '00:00:00,500');
    assert.throws(
      () => callTool('shift_sync_subtitles', { filePath: srtPath, outputPath: shiftedPath, offsetMs: -500 }),
      /Refusing to overwrite/
    );

    // 4. convert_srt_to_ass_safezone
    const ass = callTool('convert_srt_to_ass_safezone', {
      filePath: srtPath,
      outputPath: assPath,
      platform: 'strict',
      maxWordsPerCue: 4,
    });
    assert.equal(fs.existsSync(assPath), true);
    assert.ok(ass.outputDialogues > 5);
    const assText = fs.readFileSync(assPath, 'utf8');
    assert.match(assText, /PlayResX: 1080/);
    assert.match(assText, /PlayResY: 1920/);
    assert.match(assText, /,50,190,480,1/);

    // 5. export_youtube_chapters
    const chapters = callTool('export_youtube_chapters', { filePath: srtPath, chapterCount: 4 });
    assert.ok(chapters.chapters.length >= 2);
    assert.equal(chapters.chapters[0].timestamp, '00:00');

    // 6. master_podcast_audio (-16 LUFS stereo podcast standard)
    execFileSync(
      'ffmpeg',
      [
        '-hide_banner',
        '-y',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4',
        '-af', 'volume=-8dB',
        '-ac', '2',
        '-c:a', 'pcm_s16le',
        rawWav,
      ],
      { stdio: 'ignore' }
    );
    const mastered = callTool('master_podcast_audio', {
      inputPath: rawWav,
      outputPath: masteredWav,
      preset: 'podcast-stereo',
    });
    assert.equal(fs.existsSync(masteredWav), true);
    assert.equal(mastered.pass, true);
    assert.ok(Math.abs(mastered.after.integratedLufs - -16) <= 1.5);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
