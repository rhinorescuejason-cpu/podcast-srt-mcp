import readline from 'node:readline';
import {
  convertSrtToAssSafezone,
  exportYoutubeChapters,
  findShortHooks,
  masterPodcastAudio,
  parseCleanSrt,
  shiftSyncSubtitles,
} from './podcast-engine.mjs';

export const SERVER_INFO = {
  name: 'podcast-srt-mcp',
  version: '0.1.0',
};

export const TOOLS = [
  {
    name: 'parse_clean_srt',
    description:
      'Parse a local .srt or .vtt file (or inline subtitleText), strip timestamps and optional filler words (um/uh/like/you know), and return a clean transcript with word count and estimated spoken duration.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Path to local .srt or .vtt file.' },
        subtitleText: { type: 'string', description: 'Optional inline SRT/VTT text if not reading from disk.' },
        removeFillers: { type: 'boolean', description: 'Strip common spoken fillers like um/uh/you know (default: true).' },
        wpm: { type: 'number', description: 'Speaking pace in words per minute for duration estimate (default: 155).' },
      },
    },
  },
  {
    name: 'find_short_hooks',
    description:
      'Scan a podcast or YouTube .srt/.vtt transcript to rank non-overlapping 25–60s viral Shorts/Reels candidate segments with opening 3-second hooks, WPM pacing, and clean sentence boundaries.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Path to local .srt or .vtt file.' },
        subtitleText: { type: 'string', description: 'Optional inline SRT/VTT text.' },
        minSec: { type: 'number', description: 'Minimum clip length in seconds (default: 25).' },
        maxSec: { type: 'number', description: 'Maximum clip length in seconds (default: 60).' },
        maxClips: { type: 'number', description: 'Maximum non-overlapping candidate clips to return (default: 5).' },
      },
    },
  },
  {
    name: 'shift_sync_subtitles',
    description:
      'Shift every cue timestamp in a local .srt/.vtt file by an exact millisecond offset (positive or negative) to fix audio/subtitle sync drift without overwriting the original file.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Path to local .srt or .vtt file.' },
        outputPath: { type: 'string', description: 'Optional non-existing output .srt path.' },
        offsetMs: { type: 'number', description: 'Time shift in milliseconds (e.g., -350 or 500).' },
      },
      required: ['filePath', 'offsetMs'],
    },
  },
  {
    name: 'convert_srt_to_ass_safezone',
    description:
      'Convert .srt/.vtt captions into a styled 1080x1920 (9:16) .ass subtitle file locked inside YouTube Shorts, TikTok, and Instagram Reels safe zones (MarginV=480, MarginR=190) with short mobile-friendly word chunks.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Path to local .srt or .vtt file.' },
        subtitleText: { type: 'string', description: 'Optional inline SRT/VTT text.' },
        outputPath: { type: 'string', description: 'Optional non-existing output .ass path.' },
        platform: { type: 'string', enum: ['strict', 'tiktok', 'shorts', 'reels'], description: 'Target safe-zone profile (default: strict).' },
        maxWordsPerCue: { type: 'number', description: 'Maximum words displayed per mobile caption burst (default: 4).' },
      },
    },
  },
  {
    name: 'export_youtube_chapters',
    description:
      'Generate ready-to-paste YouTube chapter timestamps (starting at 00:00) and episode show-notes markers from an .srt or .vtt transcript.',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Path to local .srt or .vtt file.' },
        subtitleText: { type: 'string', description: 'Optional inline SRT/VTT text.' },
        chapterCount: { type: 'number', description: 'Target number of chapters between 2 and 20 (default: 5).' },
      },
    },
  },
  {
    name: 'master_podcast_audio',
    description:
      'Run non-destructive two-pass linear FFmpeg loudnorm mastering for podcast-stereo (-16 LUFS), podcast-mono (-19 LUFS), or youtube-shorts (-14 LUFS) with verified before/after LUFS & true peak.',
    inputSchema: {
      type: 'object',
      properties: {
        inputPath: { type: 'string', description: 'Path to local audio or video file.' },
        outputPath: { type: 'string', description: 'Optional non-existing output file path.' },
        preset: {
          type: 'string',
          enum: ['podcast-stereo', 'podcast-mono', 'youtube-shorts'],
          description: 'Loudness mastering target preset (default: podcast-stereo = -16 LUFS).',
        },
      },
      required: ['inputPath'],
    },
  },
];

export function callTool(name, args = {}) {
  switch (name) {
    case 'parse_clean_srt':
      return parseCleanSrt(args);
    case 'find_short_hooks':
      return findShortHooks(args);
    case 'shift_sync_subtitles':
      return shiftSyncSubtitles(args);
    case 'convert_srt_to_ass_safezone':
      return convertSrtToAssSafezone(args);
    case 'export_youtube_chapters':
      return exportYoutubeChapters(args);
    case 'master_podcast_audio':
      return masterPodcastAudio(args);
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

export function handleJsonRpcMessage(msg) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return {
      jsonrpc: '2.0',
      id: msg?.id ?? null,
      error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' },
    };
  }
  const isNotification = msg.id === undefined || msg.id === null;
  if (msg.method === 'notifications/initialized' || msg.method === 'notifications/cancelled') {
    return null;
  }
  if (msg.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: msg.params?.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      },
    };
  }
  if (msg.method === 'ping') return { jsonrpc: '2.0', id: msg.id, result: {} };
  if (msg.method === 'tools/list') return { jsonrpc: '2.0', id: msg.id, result: { tools: TOOLS } };
  if (msg.method === 'tools/call') {
    const toolName = msg.params?.name;
    const toolArgs = msg.params?.arguments || {};
    if (!toolName || !TOOLS.some((t) => t.name === toolName)) {
      return { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: `Unknown tool "${toolName}"` } };
    }
    try {
      const output = callTool(toolName, toolArgs);
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: { content: [{ type: 'text', text: JSON.stringify(output, null, 2) }], isError: false },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: { content: [{ type: 'text', text: `Error: ${err.message}` }], isError: true },
      };
    }
  }
  if (isNotification) return null;
  return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
}

export function startMcpServer() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
      return;
    }
    const resp = handleJsonRpcMessage(parsed);
    if (resp) process.stdout.write(JSON.stringify(resp) + '\n');
  });
}
