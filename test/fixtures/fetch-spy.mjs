// Preloaded with `node --import` by test/leak.test.mjs. Replaces fetch so no
// test reaches the network, records where every request was headed, and
// answers with an error body that ECHOES the Authorization header — the worst
// case for a server that quotes API errors back to the caller.
import { appendFileSync } from 'node:fs';

const LOG = process.env.SPY_LOG;

globalThis.fetch = async (input, init = {}) => {
  const url = String(input instanceof Request ? input.url : input);
  const headers = new Headers(init.headers || {});
  const auth = headers.get('authorization') || '';
  if (LOG) {
    appendFileSync(
      LOG,
      `${JSON.stringify({ url, method: init.method || 'GET', hasAuth: Boolean(auth) })}\n`,
    );
  }
  return new Response(
    JSON.stringify({ err: `Token invalid: ${auth}`, ECODE: 'OAUTH_025', echo: auth }),
    { status: 401, statusText: 'Unauthorized', headers: { 'Content-Type': 'application/json' } },
  );
};
