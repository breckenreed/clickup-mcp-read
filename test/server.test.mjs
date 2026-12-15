// End-to-end over the real stdio protocol: the server is spawned exactly as a
// host would spawn it. Credentials are fake and nothing here reaches ClickUp —
// every case is answered before the first request would be made.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

const SERVER = fileURLToPath(new URL('../src/index.mjs', import.meta.url));
const ENV = { CLICKUP_API_KEY: 'pk_fake', CLICKUP_TEAM_ID: '9012345678' };

// Feeds the server a list of messages, collects what it writes back, and
// resolves once it has answered every id it was given.
function talk(messages, { env = {}, expected = messages.length, preload } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...(preload ? ['--import', preload] : []), SERVER], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, ...ENV, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const replies = [];
    let out = '';
    let err = '';
    const done = (value) => {
      clearTimeout(timer);
      child.kill();
      resolve(value);
    };
    const timer = setTimeout(
      () => done({ replies, stderr: err, code: null, timedOut: true }),
      15000,
    );

    child.stdout.on('data', (chunk) => {
      out += chunk;
      const lines = out.split('\n');
      out = lines.pop();
      for (const line of lines) {
        if (line.trim()) replies.push(JSON.parse(line));
      }
      if (replies.length >= expected) done({ replies, stderr: err, code: null });
    });
    child.stderr.on('data', (chunk) => {
      err += chunk;
    });
    child.on('error', reject);
    child.on('exit', (code) => done({ replies, stderr: err, code }));

    for (const message of messages) {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    }
  });
}

const initialize = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
  },
};
const listTools = { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} };

let handshake;
const shared = async () => {
  handshake ??= await talk([initialize, listTools]);
  return handshake;
};

const call = (id, name, args) => ({
  jsonrpc: '2.0',
  id,
  method: 'tools/call',
  params: { name, ...(args === undefined ? {} : { arguments: args }) },
});

test('initialize answers as this server, not as the one it wraps', async () => {
  const { replies } = await shared();
  const info = replies.find((r) => r.id === 1)?.result?.serverInfo;

  assert.equal(info.name, 'clickup-mcp-read');
  assert.match(info.version, /^\d+\.\d+\.\d+$/);
});

test('tools/list returns the read-only set, native tools included', async () => {
  const { replies } = await shared();
  const names = replies.find((r) => r.id === 2).result.tools.map((t) => t.name);

  assert.equal(names.length, 16);
  for (const expected of [
    'get_task',
    'get_list_statuses',
    'get_task_tree',
    'get_task_activity',
    'get_workspace_hierarchy',
    'search_tasks',
    'task_comments',
    'get_container',
    'find_members',
    'operate_tags',
    'task_time_tracking',
    'get_custom_fields',
    'get_comment_replies',
    'get_list_comments',
    'get_time_in_status',
    'get_current_user',
  ]) {
    assert.ok(names.includes(expected), `${expected} is exposed`);
  }
});

test('no write tool is ever advertised', async () => {
  const { replies } = await shared();
  const names = replies.find((r) => r.id === 2).result.tools.map((t) => t.name);

  for (const write of [
    'manage_task',
    'manage_container',
    'attach_file_to_task',
    'manage_document',
  ]) {
    assert.equal(names.includes(write), false, `${write} must not be listed`);
  }
});

test('every exposed tool is annotated read-only and non-destructive', async () => {
  const { replies } = await shared();
  const tools = replies.find((r) => r.id === 2).result.tools;

  for (const tool of tools) {
    const a = tool.annotations;
    assert.ok(a, `${tool.name} carries annotations`);
    assert.equal(a.readOnlyHint, true, `${tool.name} is read-only`);
    assert.equal(a.destructiveHint, false, `${tool.name} is not destructive`);
    for (const hint of ['idempotentHint', 'openWorldHint']) {
      assert.equal(typeof a[hint], 'boolean', `${tool.name}.${hint}`);
    }
  }
});

test('the advertised schema offers no write action', async () => {
  const { replies } = await shared();
  const tools = replies.find((r) => r.id === 2).result.tools;
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]));

  assert.deepEqual(
    byName.task_comments.inputSchema.properties.action.enum,
    ['get'],
  );
  assert.deepEqual(
    byName.task_time_tracking.inputSchema.properties.action.enum,
    ['get_entries', 'get_current'],
  );
  assert.deepEqual(byName.operate_tags.inputSchema.properties.action.enum, ['list']);
  assert.deepEqual(byName.operate_tags.inputSchema.properties.scope.enum, ['space']);
  // the parameters that only exist to carry a write are gone with them
  assert.equal(
    'commentText' in byName.task_comments.inputSchema.properties,
    false,
  );
  assert.equal(
    'timeEntryId' in byName.task_time_tracking.inputSchema.properties,
    false,
  );
});

test('search_tasks carries the rewritten description', async () => {
  const { replies } = await shared();
  const tools = replies.find((r) => r.id === 2).result.tools;
  const search = tools.find((t) => t.name === 'search_tasks');
  const comments = tools.find((t) => t.name === 'task_comments');

  assert.match(search.description, /Pick ONE of three modes/);
  // ClickUp refuses task history to personal tokens, so neither description
  // may promise it.
  const activity = tools.find((t) => t.name === 'get_task_activity');
  assert.match(comments.description, /comments ONLY/);
  assert.match(activity.description, /REFUSES system events/);
});

test('a write tool named directly is refused, not forwarded', async () => {
  const { replies } = await talk(
    [
      call(1, 'manage_task', { action: 'create', name: 'x', listId: '1' }),
      call(2, 'manage_container', { type: 'list', action: 'delete', listId: '1' }),
      call(3, 'attach_file_to_task', { taskId: '1', file_path: '/etc/passwd' }),
      call(4, 'manage_document', { action: 'create', name: 'x' }),
    ],
    { expected: 4 },
  );

  assert.equal(replies.length, 4);
  for (const reply of replies) {
    assert.equal(reply.result.isError, true);
    assert.match(reply.result.content[0].text, /READ-ONLY/);
  }
});

test('a write action on an allowed tool is refused, not forwarded', async () => {
  const { replies } = await talk(
    [
      call(1, 'task_comments', { action: 'create', taskId: '1', commentText: 'hi' }),
      call(2, 'task_time_tracking', { action: 'start', taskId: '1' }),
      call(3, 'task_time_tracking', { action: 'delete_entry', timeEntryId: '1' }),
      call(4, 'operate_tags', { scope: 'space', action: 'delete', spaceId: '1' }),
      call(5, 'operate_tags', { scope: 'task', action: 'add', taskId: '1' }),
    ],
    { expected: 5 },
  );

  assert.equal(replies.length, 5);
  for (const reply of replies) {
    assert.equal(reply.result.isError, true);
    assert.match(reply.result.content[0].text, /READ-ONLY/);
  }
});

test('a refusal tells the agent to stop rather than route around it', async () => {
  const { replies } = await talk([call(1, 'manage_task', { action: 'create' })], {
    expected: 1,
  });

  const text = replies[0].result.content[0].text;
  assert.match(text, /Do not retry/);
  assert.match(text, /not possible here/);
});

test('ENABLED_TOOLS cannot put a write tool back over the wire', async () => {
  const { replies, stderr } = await talk([initialize, listTools], {
    env: { ENABLED_TOOLS: 'manage_task,search_tasks,attach_file_to_task' },
  });
  const names = replies.find((r) => r.id === 2).result.tools.map((t) => t.name);

  assert.equal(names.includes('manage_task'), false);
  assert.equal(names.includes('attach_file_to_task'), false);
  assert.ok(names.includes('search_tasks'));
  assert.match(stderr, /ignoring write-capable ENABLED_TOOLS entries/);
});

test('a native tool reports a missing taskId instead of calling ClickUp', async () => {
  const { replies } = await talk(
    [call(1, 'get_task_tree', {}), call(2, 'get_task_activity', {}), call(3, 'get_task', {})],
    { expected: 3 },
  );

  for (const reply of replies) {
    assert.equal(reply.result.isError, true);
    assert.match(reply.result.content[0].text, /taskId is required/);
  }
});

test('get_list_statuses reports a missing listId instead of calling ClickUp', async () => {
  const { replies } = await talk([call(1, 'get_list_statuses', {})], { expected: 1 });

  assert.equal(replies[0].result.isError, true);
  assert.match(replies[0].result.content[0].text, /listId is required/);
});

test('a native tool call with no arguments at all is answered, not dropped', async () => {
  const { replies } = await talk([call(1, 'get_task_tree')], { expected: 1 });

  assert.equal(replies[0].result.isError, true);
});

test('a JSON-RPC batch is refused rather than forwarded', async () => {
  const { replies } = await talk(
    [[{ jsonrpc: '2.0', id: 7, method: 'tools/list', params: {} }]],
    { expected: 1 },
  );

  assert.equal(replies[0].id, 7);
  assert.equal(replies[0].error.code, -32600);
});

test('missing credentials stop the server with a message naming them', async () => {
  const { code, stderr } = await talk([], { env: { CLICKUP_API_KEY: '' }, expected: 0 });

  assert.equal(code, 1);
  assert.match(stderr, /missing required environment: CLICKUP_API_KEY/);
});

test('CLICKUP_MCP_ENTRY cannot point the token at code outside the package', async () => {
  const { code, stderr } = await talk([], {
    env: { CLICKUP_MCP_ENTRY: '/tmp/not-the-server.js' },
    expected: 0,
  });

  assert.equal(code, 1);
  assert.match(stderr, /refusing CLICKUP_MCP_ENTRY/);
});

test('--version prints the version and exits', async () => {
  const out = await new Promise((resolve) => {
    const child = spawn(process.execPath, [SERVER, '--version'], {
      env: { PATH: process.env.PATH, ...ENV },
    });
    let text = '';
    child.stdout.on('data', (c) => (text += c));
    child.on('exit', () => resolve(text));
  });

  assert.match(out.trim(), /^\d+\.\d+\.\d+$/);
});

after(() => {
  handshake = null;
});

test('chat, which can read direct messages, is off until asked for', async () => {
  const { replies } = await shared();
  const names = replies.find((r) => r.id === 2).result.tools.map((t) => t.name);
  assert.equal(names.includes('read_chat'), false);

  const off = await talk([call(1, 'read_chat', { action: 'channels' })], { expected: 1 });
  assert.equal(off.replies[0].result.isError, true);
  assert.match(off.replies[0].result.content[0].text, /CHAT_SUPPORT=true/);

  const on = await talk(
    [initialize, listTools, call(3, 'read_chat', { action: 'send', channelId: 'c', text: 'x' })],
    { env: { CHAT_SUPPORT: 'true' } },
  );
  const tools = on.replies.find((r) => r.id === 2).result.tools.map((t) => t.name);
  assert.ok(tools.includes('read_chat'));
  const send = on.replies.find((r) => r.id === 3).result;
  assert.equal(send.isError, true);
  assert.match(send.content[0].text, /READ-ONLY/);
});

test('the writing tools of clickup-mcp-full are refused here', async () => {
  const writes = ['task_relations', 'custom_fields', 'comment_threads', 'bulk_tasks', 'chat'];
  const { replies } = await talk(writes.map((name, i) => call(i + 1, name, { action: 'create' })));
  assert.equal(replies.length, writes.length);
  for (const reply of replies) {
    assert.equal(reply.result.isError, true);
    assert.match(reply.result.content[0].text, /READ-ONLY/);
  }
});

test('a doc id passed as a task id is refused before any request', async () => {
  // Sent on, it comes back as 401 "Team not authorized", which reads like a
  // bad token.
  const calls = [
    call(1, 'get_task', { taskId: '2kxuzqnn-872' }),
    call(2, 'get_task_tree', { id: '2kxuzqnn-872' }),
    call(3, 'search_tasks', { taskId: '2kxuzqnn-872' }),
    call(4, 'task_comments', { action: 'get', taskId: '2kxuzqnn-872' }),
    call(5, 'get_time_in_status', { taskIds: ['86capt3b', '2kxuzqnn-872'] }),
  ];
  const off = await talk(calls);
  assert.equal(off.replies.length, calls.length);
  for (const { result } of off.replies) {
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /not a task id/);
    assert.match(result.content[0].text, /DOCUMENT_SUPPORT=true/);
  }
  const on = await talk(calls.slice(0, 1), { env: { DOCUMENT_SUPPORT: 'true' } });
  assert.match(on.replies[0].result.content[0].text, /manage_document_page/);
});

test('get_task_activity returns both the history and the comments', async () => {
  // It once called helpers that did not exist, and its own fallback hid that
  // behind "events unavailable", so assert on the content, not on isError.
  const { replies } = await talk([call(1, 'get_task_activity', { taskId: 'abc123' })], {
    preload: new URL('./fixtures/fetch-activity.mjs', import.meta.url).href,
  });
  const text = replies[0].result.content[0].text;
  assert.match(text, /2 event\(s\)/);
  assert.match(text, /alex {2}— {2}Status: to do → in progress/);
  assert.match(text, /jamie {2}— {2}Looks good/);
  assert.doesNotMatch(text, /unavailable|not defined/);
});
