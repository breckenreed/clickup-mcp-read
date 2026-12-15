import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  EXTRA_TOOL_NAMES,
  EXTRA_TOOLS,
  formatMinutes,
  makeExtraHandlers,
  renderFields,
  renderTimeInStatus,
  resolveExtraTools,
} from '../src/extra.mjs';
import { NATIVE_TOOL_NAMES, normaliseArgs, readOnlyRefusal, resolveAllowedTools } from '../src/tools.mjs';

test('every extra tool is annotated read-only, described, and unique', () => {
  for (const tool of EXTRA_TOOLS) {
    assert.ok(!NATIVE_TOOL_NAMES.has(tool.name), `${tool.name} is unique`);
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.annotations.destructiveHint, false);
    assert.equal(tool.annotations.idempotentHint, true);
    assert.equal(tool.annotations.openWorldHint, true);
    assert.match(tool.description, /READ-ONLY/);
    for (const r of tool.inputSchema.required) assert.ok(r in tool.inputSchema.properties);
  }
});

test('extras follow ENABLED_TOOLS and DISABLED_TOOLS, and chat is opt-in', () => {
  const byDefault = resolveExtraTools({});
  assert.equal(byDefault.size, EXTRA_TOOL_NAMES.size - 1);
  assert.equal(byDefault.has('read_chat'), false);
  assert.equal(resolveExtraTools({ CHAT_SUPPORT: 'true' }).has('read_chat'), true);
  assert.deepEqual([...resolveExtraTools({ ENABLED_TOOLS: 'search_tasks,read_chat' })], ['read_chat']);
  assert.equal(resolveExtraTools({ ENABLED_TOOLS: 'search_tasks' }).size, 0);
  assert.equal(
    resolveExtraTools({ CHAT_SUPPORT: 'true', DISABLED_TOOLS: 'read_chat' }).has('read_chat'),
    false,
  );
});

test('naming a native or extra tool in ENABLED_TOOLS is not reported as a write', () => {
  const { ignored } = resolveAllowedTools({ ENABLED_TOOLS: 'get_task,get_custom_fields,manage_task' });
  assert.deepEqual(ignored, ['manage_task']);
});

test('an extra that is switched off is refused', () => {
  assert.match(readOnlyRefusal('get_custom_fields', {}, new Map(), new Set()), /switched off/);
  assert.equal(
    readOnlyRefusal('get_custom_fields', {}, new Map(), new Set(['get_custom_fields'])),
    null,
  );
});

test('handlers read the documented paths', async () => {
  const calls = [];
  const h = makeExtraHandlers({
    get: async (path, opts = {}) => {
      calls.push([path, Boolean(opts.v3)]);
      return path.includes('bulk') ? { a: {}, b: {} } : {};
    },
    teamId: '99',
  });
  await h.get_custom_fields({ listId: '1' });
  await h.get_comment_replies({ commentId: '2' });
  await h.get_list_comments({ listId: '3' });
  await h.get_time_in_status({ taskIds: ['a'] });
  await h.get_time_in_status({ taskIds: ['a', 'b'] });
  await h.get_current_user({});
  await h.read_chat({ action: 'channels' });
  await h.read_chat({ action: 'messages', channelId: 'c', limit: 500 });
  await h.read_chat({ action: 'replies', messageId: 'm' });
  assert.deepEqual(calls, [
    ['/list/1/field', false],
    ['/comment/2/reply', false],
    ['/list/3/comment', false],
    ['/task/a/time_in_status', false],
    ['/task/bulk_time_in_status/task_ids?task_ids=a&task_ids=b', false],
    ['/user', false],
    ['/workspaces/99/chat/channels?limit=20', true],
    ['/workspaces/99/chat/channels/c/messages?limit=100', true],
    ['/workspaces/99/chat/messages/m/replies?limit=20', true],
  ]);
  await assert.rejects(h.read_chat({ action: 'send' }), /READ-ONLY/);
  await assert.rejects(h.get_custom_fields({}), /listId is required/);
});

test('an empty bulk time-in-status answer is explained, not rendered as nothing', async () => {
  const h = makeExtraHandlers({ get: async () => ({}), teamId: '99' });
  await assert.rejects(h.get_time_in_status({ taskIds: ['a', 'b'] }), /ClickApp/);
});

test('fields and durations render readably', () => {
  assert.equal(
    renderFields([
      { id: 'f1', name: 'Stage', type: 'drop_down', type_config: { options: [{ id: 'o1', name: 'Build' }] } },
      { id: 'f2', name: 'Team', type: 'labels', type_config: { options: [{ id: 'o2', label: 'Red' }] } },
    ]),
    'f1  Stage  (drop_down)\n    options: Build [o1]\nf2  Team  (labels)\n    options: Red [o2]',
  );
  assert.equal(formatMinutes(1501), '1d 1h 1m');
  assert.equal(formatMinutes(60), '1h');
  assert.equal(formatMinutes(0), '0m');
  assert.equal(
    renderTimeInStatus('a', {
      current_status: { status: 'open', total_time: { by_minute: 5 } },
      status_history: [{ status: 'to do', total_time: { by_minute: 60 } }],
    }),
    'a: now open for 5m\n  to do: 1h',
  );
});

test('extra arguments take the spellings the native ones do', () => {
  assert.deepEqual(normaliseArgs('get_time_in_status', { task_id: 'a' }).args, { taskIds: ['a'] });
  assert.deepEqual(normaliseArgs('get_time_in_status', { taskIds: '["a","b"]' }).args, { taskIds: ['a', 'b'] });
  assert.deepEqual(normaliseArgs('get_comment_replies', { id: '7' }).args, { commentId: '7' });
  assert.deepEqual(normaliseArgs('get_custom_fields', { list_id: '9' }).args, { listId: '9' });
});
