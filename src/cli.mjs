import {
  convertSrtToAssSafezone,
  exportYoutubeChapters,
  findShortHooks,
  masterPodcastAudio,
  parseCleanSrt,
  shiftSyncSubtitles,
} from './podcast-engine.mjs';

const HELP = `podcast-srt-mcp v0.1.0 — Local Podcast & Subtitle Post-Production MCP Server + CLI

MCP SERVER MODE (stdio JSON-RPC 2.0)
  podcast-srt-mcp                   # starts stdio MCP server
  podcast-srt-mcp --mcp             # starts stdio MCP server explicitly

STANDALONE CLI MODE
  podcast-srt-mcp clean    <file.srt|vtt> [--keep-fillers] [--wpm 155] [--json]
  podcast-srt-mcp hooks    <file.srt|vtt> [--min-sec 25] [--max-sec 60] [--max-clips 5] [--json]
  podcast-srt-mcp shift    <file.srt|vtt> --offset-ms -350 [--out shifted.srt] [--json]
  podcast-srt-mcp ass      <file.srt|vtt> --out captions.ass [--platform strict|tiktok|shorts|reels] [--max-words 4] [--json]
  podcast-srt-mcp chapters <file.srt|vtt> [--count 5] [--json]
  podcast-srt-mcp master   <audio|video>  [--out mastered.mp3] [--preset podcast-stereo|podcast-mono|youtube-shorts] [--json]
`;

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t.startsWith('--')) {
      const k = t.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) flags[k] = true;
      else {
        flags[k] = next;
        i++;
      }
    } else {
      positionals.push(t);
    }
  }
  return { positionals, flags };
}

export async function runCli(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(HELP);
    return;
  }
  const { positionals, flags } = parseArgs(argv);
  const [cmd, target] = positionals;
  const asJson = Boolean(flags.json);

  if (cmd === 'clean') {
    const res = parseCleanSrt({ filePath: target, removeFillers: !flags['keep-fillers'], wpm: flags.wpm ? Number(flags.wpm) : 155 });
    return console.log(asJson ? JSON.stringify(res, null, 2) : `${res.wordCount} words (~${res.estimatedSpokenMin} min)\n\n${res.transcript}`);
  }
  if (cmd === 'hooks') {
    const res = findShortHooks({
      filePath: target,
      minSec: flags['min-sec'] ? Number(flags['min-sec']) : 25,
      maxSec: flags['max-sec'] ? Number(flags['max-sec']) : 60,
      maxClips: flags['max-clips'] ? Number(flags['max-clips']) : 5,
    });
    return console.log(JSON.stringify(res, null, 2));
  }
  if (cmd === 'shift') {
    const res = shiftSyncSubtitles({ filePath: target, outputPath: flags.out, offsetMs: Number(flags['offset-ms']) });
    return console.log(JSON.stringify(res, null, 2));
  }
  if (cmd === 'ass') {
    const res = convertSrtToAssSafezone({
      filePath: target,
      outputPath: flags.out,
      platform: flags.platform || 'strict',
      maxWordsPerCue: flags['max-words'] ? Number(flags['max-words']) : 4,
    });
    return console.log(JSON.stringify(res, null, 2));
  }
  if (cmd === 'chapters') {
    const res = exportYoutubeChapters({ filePath: target, chapterCount: flags.count ? Number(flags.count) : 5 });
    return console.log(asJson ? JSON.stringify(res, null, 2) : res.youtubeDescriptionBlock);
  }
  if (cmd === 'master') {
    const res = masterPodcastAudio({ inputPath: target, outputPath: flags.out, preset: flags.preset || 'podcast-stereo' });
    return console.log(JSON.stringify(res, null, 2));
  }
  throw new Error(`Unknown command "${cmd}". Run \`podcast-srt-mcp --help\` for usage.`);
}
