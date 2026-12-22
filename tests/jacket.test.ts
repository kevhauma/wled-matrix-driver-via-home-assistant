import { createJacket } from '../jacket.ts';

const assertSame = (actual: unknown, expected: unknown, message: string): void => {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
};

Deno.test({
    name: 'jacket sends fixed routes, one row for every 404, and skips the polled endpoints',
    sanitizeOps: false, // the flush timer runs for the life of the process, as in production
    sanitizeResources: false,
    fn: async () => {
        const received: { method: string, route: string, status: number }[] = [];
        let auth = '';
        const tracker = Deno.serve({ port: 0, onListen: () => {} }, async request => {
            auth = request.headers.get('authorization') ?? '';
            received.push(...await request.json());
            return new Response(null, { status: 204 });
        });
        const jacket = createJacket({ url: `http://127.0.0.1:${tracker.addr.port}`, token: 'test-token' });
        const get = (path: string, method = 'GET') => new Request(`http://panel${path}`, { method });

        jacket.record(get('/api/library'), '/api/library', 200, performance.now());
        jacket.record(get('/api/state'), '/api/state', 200, performance.now());
        jacket.record(get('/api/preview/device', 'POST'), '/api/preview/device', 200, performance.now());
        jacket.record(get('/api/wp-admin/123'), '/api/wp-admin/123', 404, performance.now());

        for (let waited = 0; received.length < 2 && waited < 8000; waited += 100) {
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        await tracker.shutdown();

        assertSame(received.map(({ method, route, status }) => [method, route, status]), [
            ['GET', '/api/library', 200],
            ['GET', '/api/(unknown)', 404],
        ], 'events');
        assertSame(auth, 'Bearer test-token', 'token');
        assertSame(
            jacket.tag('<head></head>'),
            `<head><script defer src="http://127.0.0.1:${tracker.addr.port}/s.js"></script></head>`,
            'tag',
        );
    },
});

Deno.test('jacket without a url adds no tag', () => {
    assertSame(createJacket({ url: '', token: '' }).tag('<head></head>'), '<head></head>', 'tag');
});
