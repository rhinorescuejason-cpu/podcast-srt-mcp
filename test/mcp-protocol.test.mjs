import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import readline from 'node:readline';

const BIN = path.resolve(import.meta.dirname, '..', 'bin', 'podcast-srt-mcp.mjs');

function startClient() {
  const child = spawn(process.execPath, [BIN, '--mcp'], { stdio: ['pipe', 'pipe', 'pipe'] });
  const rl = readline.createInterface({ input: child.stdout });
  const waiters = new Map();
  rl.on('line', (line) => {
    const msg = JSON.parse(line);
    if (msg.id != null && waiters.has(msg.id)) {
      const resolve = waiters.get(msg.id);
      waiters.delete(msg.id);
      resolve(msg);
    }
  });
  let idSeq = 1;
  return {
    request(method, params = {}) {
      const id = idSeq++;
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`Timeout: ${method}`)), 15000);
        waiters.set(id, (msg) => {
          clearTimeout(t);
          resolve(msg);
        });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });
    },
    close() {
      rl.close();
      child.kill();
    },
  };
}

test('MCP stdio server initializes and lists all 6 podcast & subtitle tools', async () => {
  const client = startClient();
  try {
    const init = await client.request('initialize', { protocolVersion: '2024-11-05' });
    assert.equal(init.result.serverInfo.name, 'podcast-srt-mcp');

    const list = await client.request('tools/list');
    const names = list.result.tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      'convert_srt_to_ass_safezone',
      'export_youtube_chapters',
      'find_short_hooks',
      'master_podcast_audio',
      'parse_clean_srt',
      'shift_sync_subtitles',
    ]);

    const inline = await client.request('tools/call', {
      name: 'parse_clean_srt',
      arguments: {
        subtitleText: '1\n00:00:00,000 --> 00:00:03,000\nUm, why do 90% of podcast clips fail in the first 3 seconds?\n',
      },
    });
    assert.equal(inline.result.isError, false);
    const payload = JSON.parse(inline.result.content[0].text);
    assert.ok(!payload.transcript.toLowerCase().includes('um,'));
    assert.match(payload.transcript, /90% of podcast clips fail/);
  } finally {
    client.close();
  }
});
