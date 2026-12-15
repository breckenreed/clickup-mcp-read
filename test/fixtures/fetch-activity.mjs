// Preloaded by test/server.test.mjs: answers the requests get_task_activity
// makes with one page of history and one page of comments.
const json = (body) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

globalThis.fetch = async (input) => {
  const { pathname, searchParams } = new URL(String(input));
  const firstPage = !searchParams.has('start');
  if (pathname.endsWith('/history')) {
    return json({
      history: firstPage
        ? [{
            id: 'h1',
            date: '1772524800000',
            field: 'status',
            user: { username: 'alex' },
            before: { status: 'to do' },
            after: { status: 'in progress' },
          }]
        : [],
    });
  }
  if (pathname.endsWith('/comment')) {
    return json({
      comments: firstPage
        ? [{ id: 'c1', date: '1772611200000', user: { username: 'jamie' }, comment_text: 'Looks good' }]
        : [],
    });
  }
  return json({ id: 'abc123', name: 'Migrate billing service' });
};
