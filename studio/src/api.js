// Thin client for the dev-only Studio API (studio/server/api.js).
const BASE = '/__studio/api';

async function call(method, path, { body, etag } = {}) {
    const headers = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (etag) headers['if-match'] = etag;
    const r = await fetch(BASE + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    const data = await r.json().catch(() => null);
    return { status: r.status, ok: r.ok, data, etag: r.headers.get('etag') };
}

export const api = {
    campaign: () => call('GET', '/campaign'),
    file: (path) => call('GET', path),
    put: (path, body, etag) => call('PUT', path, { body, etag }),
    validate: (body) => call('POST', '/validate', { body }),
    create: (id, title) => call('POST', '/missions', { body: { id, title } }),
    remove: (id, etag) => call('DELETE', `/missions/${id}`, { etag })
};
