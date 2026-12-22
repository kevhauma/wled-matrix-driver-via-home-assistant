/**
 * jacket: page views and `/api` calls, sent to the owner's usage tracker.
 * The fetch-handler copy of jacket's README § Backend middleware. With no
 * url, nothing is sent and no timer starts.
 */

type ApiEvent = { ts: number, method: string, route: string, status: number, durationMs: number, ua: string };

/** The editor calls these every second while it is open; they would drown every other call. */
const POLLED = new Set(['/api/state', '/api/preview/device']);

export type Jacket = {
    record: (request: Request, pathname: string, status: number, start: number) => void,
    tag: (html: string) => string,
};

export const createJacket = ({ url, token }: { url: string, token: string }): Jacket => {
    const buffer: ApiEvent[] = []; // capped at 500, so a down tracker never grows memory

    if (url) {
        const timer = setInterval(() => {
            // 25 per POST stays under jacket's 16 KB body limit. A failed batch is dropped.
            while (buffer.length) {
                fetch(`${url}/e`, {
                    method: 'POST',
                    body: JSON.stringify(buffer.splice(0, 25)),
                    signal: AbortSignal.timeout(2000),
                    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
                }).then(response => response.body?.cancel(), () => {});
            }
        }, 5000);
        Deno.unrefTimer(timer);
    }

    return {
        record: (request, pathname, status, start) => {
            if (!url || POLLED.has(pathname) || buffer.length >= 500) {
                return;
            }
            buffer.push({
                ts: Date.now(),
                method: request.method,
                // Every endpoint is a fixed path; a 404 is a guess or a probe, so one row for all of them.
                route: status === 404 ? '/api/(unknown)' : pathname,
                status,
                durationMs: performance.now() - start,
                ua: (request.headers.get('user-agent') ?? '').slice(0, 256),
            });
        },
        tag: html => (url ? html.replace('</head>', `<script defer src="${url}/s.js"></script></head>`) : html),
    };
};
