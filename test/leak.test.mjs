// Credential-leak tests. The server runs exactly as a host runs it, with a
// canary token and a fetch spy (test/fixtures/fetch-spy.mjs) that refuses every
// request with a body echoing the token back. Every native tool is
// called, plus hostile ids, and the test asserts:
//   - the canary never appears in anything the server writes (stdout, stderr);
//   - every request went to https://api.clickup.com and nowhere else;
//   - every request was a GET, whichever tool made it.
// Nothing here touches the network.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

const SERVER = fileURLToPath(new URL('../src/index.mjs', import.meta.url));
const SPY = fileURLToPath(new URL('./fixtures/fetch-spy.mjs', import.meta.url));
const CANARY = 'pk_314159265_CANARYTOKENDONOTLEAK0123456789';
const dir = mkdtempSync(join(tmpdir(), 'cmr-leak-'));
const SPY_LOG = join(dir, 'requests.jsonl');
after(() => rmSync(dir, { recursive: true, force: true }));

const HOSTILE = [
  '//evil.example/x',
  'https://evil.example/',
  '@evil.example',
  '../../../v2/user',
  '%2F%2Fevil.example',
  'x?redirect=https://evil.example',
  'x#frag',
];

function calls() {
  const list = [
    ['get_task', { taskId: 'abc123' }],
    ['get_task', { taskId: 'DEV-12' }],
    ['get_list_statuses', { listId: '900' }],
    ['get_task_tree', { taskId: 'abc123' }],
    ['get_task_activity', { taskId: 'abc123' }],
    ['get_custom_fields', { listId: '9' }],
    ['get_comment_replies', { commentId: '1' }],
    ['get_list_comments', { listId: '9' }],
    ['get_time_in_status', { taskIds: ['a'] }],
    ['get_time_in_status', { taskIds: ['a', 'b'] }],
    ['read_chat', { action: 'channels' }],
    ['read_chat', { action: 'messages', channelId: 'c' }],
    ['read_chat', { action: 'replies', messageId: 'm' }],
    ['get_current_user', {}],
  ];
  for (const bad of HOSTILE) {
    list.push(['get_task', { taskId: bad }]);
    list.push(['get_list_statuses', { listId: bad }]);
    list.push(['get_comment_replies', { commentId: bad }]);
    list.push(['get_time_in_status', { taskIds: [bad, bad] }]);
    list.push(['read_chat', { action: 'messages', channelId: bad }]);
  }
  return list;
}

function run(messages, expected) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', SPY, SERVER], {
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        CLICKUP_API_KEY: CANARY,
        CLICKUP_TEAM_ID: '9012345678',
        REQUEST_SPACING: '0',
        CHAT_SUPPORT: 'true',
        SPY_LOG,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    let answered = 0;
    const timer = setTimeout(() => finish(true), 30000);
    const finish = (timedOut = false) => {
      clearTimeout(timer);
      child.kill();
      resolve({ out, err, answered, timedOut });
    };
    child.stdout.on('data', (c) => {
      out += c;
      answered = out.split('\n').filter((l) => l.includes('"id":')).length;
      if (answered >= expected) setTimeout(() => finish(), 300); // let stderr drain
    });
    child.stderr.on('data', (c) => {
      err += c;
    });
    child.on('error', reject);
    for (const m of messages) child.stdin.write(`${JSON.stringify(m)}\n`);
  });
}

let result;
const shared = async () => {
  if (result) return result;
  const list = calls();
  const messages = [
    {
      jsonrpc: '2.0',
      id: 0,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } },
    },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    ...list.map(([name, args], i) => ({
      jsonrpc: '2.0',
      id: i + 1,
      method: 'tools/call',
      params: { name, arguments: args },
    })),
  ];
  result = { ...(await run(messages, list.length + 1)), total: list.length };
  return result;
};

test('every tool call is answered', async () => {
  const { answered, total, timedOut } = await shared();
  assert.equal(timedOut, false, 'server answered before the timeout');
  assert.ok(answered >= total, `answered ${answered} of ${total}`);
});

test('the token never appears in tool results, even when the API echoes it', async () => {
  const { out } = await shared();
  assert.ok(out.includes('Token invalid'), 'the echoed error reached the caller');
  assert.ok(!out.includes(CANARY), 'canary token found in stdout');
  assert.ok(!out.includes(CANARY.slice(3)), 'token body found in stdout');
});

test('the token never appears in logs', async () => {
  const { err } = await shared();
  assert.ok(!err.includes(CANARY), 'canary token found in stderr');
  assert.ok(!err.includes(CANARY.slice(3)), 'token body found in stderr');
});

test('every request is a GET to https://api.clickup.com and nowhere else', async () => {
  await shared();
  assert.ok(existsSync(SPY_LOG), 'the spy recorded requests');
  const requests = readFileSync(SPY_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(requests.length >= 20, `recorded ${requests.length} requests`);
  for (const r of requests) {
    const url = new URL(r.url);
    assert.equal(url.origin, 'https://api.clickup.com', `request went to ${r.url}`);
    assert.equal(r.method, 'GET', `${r.method} sent to ${r.url}`);
    assert.equal(r.hasAuth, true);
  }
});
