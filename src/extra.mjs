/**
 * Extra native reads: the parts of the official ClickUp MCP that neither the
 * wrapped upstream server nor the four original native tools cover.
 *
 *   get_custom_fields    the custom fields a list offers, with their options
 *   get_comment_replies  the threaded replies under one comment
 *   get_list_comments    comments posted on a list rather than on a task
 *   get_time_in_status   how long tasks spent in each status (one or many)
 *   get_current_user     who the token acts as, their timezone and current time
 *   read_chat            channels, messages, replies (opt-in, see below)
 *
 * clickup-mcp-full has writing counterparts of these. Here a handler is given
 * a single function, `get(path, { v3 })`, which is the server's one GET-only
 * helper: there is no method to choose, so none of these can become a write.
 *
 * read_chat is off unless CHAT_SUPPORT=true or ENABLED_TOOLS names it. It can
 * read direct messages, and an existing install must not start exposing those
 * to an agent because of an update.
 */

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

const str = (description) => ({ type: 'string', description });

export const EXTRA_TOOLS = [
  {
    name: 'get_custom_fields',
    description:
      'List the custom fields available on a ClickUp list, with id, name, ' +
      'type and, for drop-downs and labels, every option (READ-ONLY). Use it ' +
      'to learn field ids before filtering search_tasks by custom_fields. For ' +
      'the values set on one task, call get_task instead.',
    annotations: { title: 'Custom fields of a list', ...READ_ONLY },
    inputSchema: {
      type: 'object',
      properties: {
        listId: str('REQUIRED: id of the list, e.g. "901234567890".'),
      },
      required: ['listId'],
    },
  },
  {
    name: 'get_comment_replies',
    description:
      'Read the threaded replies under one comment (READ-ONLY). task_comments ' +
      'returns top-level comments only; pass the id of one of them here.',
    annotations: { title: 'Replies to a comment', ...READ_ONLY },
    inputSchema: {
      type: 'object',
      properties: {
        commentId: str('REQUIRED: id of the comment, from task_comments or get_list_comments.'),
      },
      required: ['commentId'],
    },
  },
  {
    name: 'get_list_comments',
    description:
      'Read the comments posted on a LIST itself, not on its tasks ' +
      '(READ-ONLY). For the comments on a task use task_comments.',
    annotations: { title: 'Comments on a list', ...READ_ONLY },
    inputSchema: {
      type: 'object',
      properties: {
        listId: str('REQUIRED: id of the list, e.g. "901234567890".'),
      },
      required: ['listId'],
    },
  },
  {
    name: 'get_time_in_status',
    description:
      'How long one or more tasks have spent in each status, and the status ' +
      'each is in now (READ-ONLY). Pass up to 100 task ids. Needs the "Total ' +
      'time in Status" ClickApp, which is not on the Free plan.',
    annotations: { title: 'Time in status', ...READ_ONLY },
    inputSchema: {
      type: 'object',
      properties: {
        taskIds: {
          type: 'array',
          items: { type: 'string' },
          description:
            'REQUIRED: one or more task ids, e.g. "86capt3b". NOT doc ids ' +
            'like "2kxuzqnn-872".',
        },
      },
      required: ['taskIds'],
    },
  },
  {
    name: 'get_current_user',
    description:
      'Who the ClickUp token acts as: user id, name, email, timezone, and the ' +
      'current date and time in that timezone (READ-ONLY). Call it before ' +
      'turning "today", "tomorrow" or "this week" into a date.',
    annotations: { title: 'Current user and time', ...READ_ONLY },
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'read_chat',
    description:
      'Read ClickUp Chat (READ-ONLY; this server cannot send messages). Actions:\n' +
      '- channels: the chat channels and direct messages the token can see.\n' +
      '- messages: the latest messages in channelId.\n' +
      '- replies: the replies under messageId.',
    annotations: { title: 'Read chat messages', ...READ_ONLY },
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['channels', 'messages', 'replies'] },
        channelId: str('For messages: the channel id, from action "channels".'),
        messageId: str('For replies: the message id, from action "messages".'),
        limit: { type: 'number', description: 'How many to return (default 20, max 100).' },
      },
      required: ['action'],
    },
  },
];

export const EXTRA_TOOL_NAMES = new Set(EXTRA_TOOLS.map((t) => t.name));

const OPT_IN = new Map([['read_chat', 'CHAT_SUPPORT']]);

const csv = (value) =>
  new Set(String(value || '').split(',').map((part) => part.trim()).filter(Boolean));

// Same rules as the proxied tools: ENABLED_TOOLS narrows, DISABLED_TOOLS
// subtracts. An opt-in tool also needs its switch, or to be named outright.
export function resolveExtraTools(env = {}) {
  const enabled = csv(env.ENABLED_TOOLS);
  const disabled = csv(env.DISABLED_TOOLS);
  return new Set(
    [...EXTRA_TOOL_NAMES].filter((name) => {
      if (disabled.has(name)) return false;
      if (enabled.size) return enabled.has(name);
      const flag = OPT_IN.get(name);
      return !flag || String(env[flag]).trim() === 'true';
    }),
  );
}

// ── Rendering ──────────────────────────────────────────────────────────────

const enc = encodeURIComponent;

const need = (args, key) => {
  const value = String(args?.[key] ?? '').trim();
  if (!value) throw new Error(`${key} is required`);
  return value;
};

const oneLine = (text, max = 400) => {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

const stamp = (ms) => {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '(no date)';
  return new Date(n).toISOString().slice(0, 16).replace('T', ' ');
};

export const formatMinutes = (minutes) => {
  const m = Math.round(Number(minutes) || 0);
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  const rest = m % 60;
  return [d && `${d}d`, h && `${h}h`, (rest || m === 0) && `${rest}m`]
    .filter(Boolean)
    .join(' ');
};

const replyCount = (n) => `${n} ${n === 1 ? 'reply' : 'replies'}`;

export function renderFields(fields) {
  if (!fields?.length) return '(no custom fields on this list)';
  return fields
    .map((f) => {
      const options = (f.type_config?.options || [])
        .map((o) => `${o.name ?? o.label} [${o.id}]`)
        .join(', ');
      return (
        `${f.id}  ${f.name}  (${f.type})${f.required ? '  required' : ''}` +
        (options ? `\n    options: ${options}` : '')
      );
    })
    .join('\n');
}

export function renderTimeInStatus(id, data) {
  const current = data?.current_status;
  const lines = (data?.status_history || []).map(
    (s) => `  ${s.status}: ${formatMinutes(s.total_time?.by_minute)}`,
  );
  return [
    `${id}: now ${current?.status ?? '?'} for ${formatMinutes(current?.total_time?.by_minute)}`,
    ...lines,
  ].join('\n');
}

const renderComment = (c) =>
  `${stamp(c.date)}  ${c.user?.username ?? '?'}  [${c.id}]` +
  `${Number(c.reply_count) ? `  (${replyCount(Number(c.reply_count))})` : ''}` +
  `  ${oneLine(c.comment_text)}`;

const renderMessage = (m) =>
  `${stamp(m.date)}  ${m.user_id ?? '?'}  [${m.id}]` +
  `${m.replies_count ? `  (${replyCount(m.replies_count)})` : ''}` +
  `  ${oneLine(m.content)}`;

const withHeader = (header, rows) => [header, ...rows].join('\n');

// ── Handlers ───────────────────────────────────────────────────────────────

export function makeExtraHandlers({ get, teamId }) {
  const chat = `/workspaces/${enc(String(teamId || '').trim())}/chat`;

  return {
    async get_custom_fields(args) {
      const listId = need(args, 'listId');
      const data = await get(`/list/${enc(listId)}/field`);
      return `Custom fields on list ${listId}:\n${renderFields(data?.fields)}`;
    },

    async get_comment_replies(args) {
      const commentId = need(args, 'commentId');
      const data = await get(`/comment/${enc(commentId)}/reply`);
      const rows = (data?.comments || []).map(renderComment);
      return withHeader(`${replyCount(rows.length)} to comment ${commentId}`, rows);
    },

    async get_list_comments(args) {
      const listId = need(args, 'listId');
      const data = await get(`/list/${enc(listId)}/comment`);
      const rows = (data?.comments || []).map(renderComment);
      return withHeader(`${rows.length} comment(s) on list ${listId}`, rows);
    },

    async get_time_in_status(args) {
      const ids = (Array.isArray(args?.taskIds) ? args.taskIds : [args?.taskIds])
        .map((v) => String(v ?? '').trim())
        .filter(Boolean);
      if (!ids.length) throw new Error('taskIds is required');
      if (ids.length > 100) throw new Error('at most 100 task ids per call');
      if (ids.length === 1) {
        return renderTimeInStatus(ids[0], await get(`/task/${enc(ids[0])}/time_in_status`));
      }
      const query = ids.map((id) => `task_ids=${enc(id)}`).join('&');
      const data = await get(`/task/bulk_time_in_status/task_ids?${query}`);
      // Without the ClickApp the bulk endpoint answers {} instead of an error.
      if (!data || !Object.keys(data).length) {
        throw new Error(
          'ClickUp returned no time-in-status data. It needs the "Total time ' +
            'in Status" ClickApp, which is not on the Free plan.',
        );
      }
      return ids
        .map((id) => (data[id] ? renderTimeInStatus(id, data[id]) : `${id}: (not returned)`))
        .join('\n');
    },

    async get_current_user() {
      const { user } = (await get('/user')) || {};
      const timeZone = user?.timezone || 'UTC';
      let now;
      try {
        now = new Intl.DateTimeFormat('en-CA', {
          timeZone,
          dateStyle: 'full',
          timeStyle: 'short',
        }).format(new Date());
      } catch {
        now = `${new Date().toISOString()} (UTC)`;
      }
      return (
        `User ${user?.id}: ${user?.username ?? '?'}${user?.email ? ` <${user.email}>` : ''}\n` +
        `Timezone: ${timeZone}\nNow there: ${now}`
      );
    },

    async read_chat(args) {
      const action = need(args, 'action');
      const limit = Math.max(1, Math.min(100, Number(args?.limit) || 20));
      if (action === 'channels') {
        const data = await get(`${chat}/channels?limit=${limit}`, { v3: true });
        const rows = (data?.data || []).map(
          (c) => `${c.id}  ${c.name || '(direct message)'}  (${c.type ?? 'CHANNEL'})`,
        );
        return withHeader(`${rows.length} channel(s)`, rows);
      }
      if (action === 'messages') {
        const channelId = need(args, 'channelId');
        const data = await get(`${chat}/channels/${enc(channelId)}/messages?limit=${limit}`, { v3: true });
        const rows = (data?.data || []).map(renderMessage);
        return withHeader(`${rows.length} message(s) in ${channelId}`, rows);
      }
      if (action === 'replies') {
        const messageId = need(args, 'messageId');
        const data = await get(`${chat}/messages/${enc(messageId)}/replies?limit=${limit}`, { v3: true });
        const rows = (data?.data || []).map(renderMessage);
        return withHeader(`${replyCount(rows.length)} to message ${messageId}`, rows);
      }
      throw new Error(
        `action "${action}" is refused: this ClickUp server is READ-ONLY. Only ` +
          '"channels", "messages" or "replies" are accepted. Do not retry; tell ' +
          'the user that sending or changing messages is not possible here.',
      );
    },
  };
}
