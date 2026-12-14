// node temantiket.test.cjs
const assert = require('node:assert/strict');
const { createSessionCookie } = require('./api/_session.js');
const receive = require('./api/temantiket-invoices.js');
const billing = require('./api/billing-state.js');
const { withTemantiket } = require('./api/_temantiket.js');

const SECRET = 's'.repeat(40);
Object.assign(process.env, { UPSTASH_REDIS_REST_URL: 'https://redis.test', UPSTASH_REDIS_REST_TOKEN: 'test', SESSION_SECRET: 'k'.repeat(40) });
const store = new Map([['dar-invoices:billing-state', JSON.stringify({ customInvoices: [{ id: 'custom-1', name: 'Punya DAR' }] })]]);
global.fetch = async (_url, options) => {
    const [command, ...args] = JSON.parse(options.body);
    let result = 'OK';
    if (command === 'GET') result = store.get(args[0]) ?? null;
    if (command === 'SET') store.set(args[0], args[1]);
    if (command === 'EVAL') {
        const [, , key, at, value] = args;
        const saved = store.get(key);
        result = saved && JSON.parse(saved).at > Number(at) ? 0 : 1;
        if (result) store.set(key, value);
    }
    return { ok: true, json: async () => ({ result }) };
};
async function call(handler, method, body, headers = {}) {
    const out = {};
    const res = { setHeader() {}, status(code) { out.code = code; return this; }, json(data) { out.data = data; return this; } };
    await handler({ method, body, headers }, res);
    return out;
}
const bearer = { authorization: `Bearer ${SECRET}` };
const invoice = (over) => ({ id: 'tmt-VOA-1', reference: 'INV-VOA-1', name: 'Sinta', description: 'VOA', date: '2026-12-01', gross: 1000, paid: 400, payments: [{ date: '2026-12-02', amount: 400 }], url: 'https://temantiket.app/invoice/x', ...over });

(async () => {
    const session = { cookie: createSessionCookie().split(';')[0] };

    assert.equal((await call(receive, 'POST', {}, bearer)).code, 503, 'no secret configured: closed');
    process.env.DAR_SYNC_SECRET = SECRET;
    assert.equal((await call(receive, 'POST', {}, {})).code, 401);
    assert.equal((await call(receive, 'POST', {}, { authorization: 'Bearer salah' })).code, 401);
    assert.equal((await call(receive, 'POST', {}, session)).code, 401, 'a dashboard login is not enough');
    assert.equal((await call(receive, 'GET', null, bearer)).code, 405);
    assert.equal((await call(receive, 'POST', { at: 'x', invoices: [] }, bearer)).code, 400);

    const sent = await call(receive, 'POST', { at: 200, invoices: [invoice(), invoice({ id: 'markaz' }), invoice({ id: 'tmt-2', url: 'javascript:alert(1)', profit: 5, cost: 9 })] }, bearer);
    assert.deepEqual(sent, { code: 200, data: { stored: true, count: 2 } }, 'an id of DAR itself is refused');

    const seen = (await call(billing, 'GET', null, session)).data;
    assert.deepEqual(seen.temantiketInvoices.map((i) => i.id), ['tmt-VOA-1', 'tmt-2']);
    assert.equal(seen.temantiketInvoices[0].payments[0].month, '2026-12');
    assert.equal(seen.temantiketInvoices[1].url, '');
    assert.equal('cost' in seen.temantiketInvoices[1], false);

    // Saving the dashboard keeps both lists, and cannot change the Temantiket one.
    const saved = (await call(billing, 'PUT', { customInvoices: [], temantiketInvoices: [] }, session)).data;
    assert.equal(saved.customInvoices.length, 0);
    assert.equal(saved.temantiketInvoices.length, 2);
    assert.equal(JSON.parse(store.get('dar-invoices:billing-state')).temantiketInvoices, undefined);

    // An older list that arrives late is ignored; a newer one replaces everything.
    assert.equal((await call(receive, 'POST', { at: 100, invoices: [] }, bearer)).data.stored, false);
    assert.equal((await call(billing, 'GET', null, session)).data.temantiketInvoices.length, 2);
    await call(receive, 'POST', { at: 300, invoices: [invoice({ paid: 1000 })] }, bearer);
    assert.equal((await call(billing, 'GET', null, session)).data.temantiketInvoices.length, 1);

    // Other accounts never get it.
    const demo = createSessionCookie('demo').split(';')[0];
    const other = await call(billing, 'GET', null, { cookie: demo, 'x-dar-workspace': 'demo' });
    assert.equal(other.code, 200);
    assert.equal('temantiketInvoices' in other.data, false);

    const merged = withTemantiket({ customInvoices: [{ id: 'a' }], paymentStatuses: { a: 'PAID' } }, [invoice()]);
    assert.deepEqual(merged.paymentStatuses, { a: 'PAID', 'tmt-VOA-1': 'DP' });
    assert.equal(merged.dpAmounts['tmt-VOA-1'], 400);

    console.log('PASS: Temantiket invoices: secret, validation, separate storage, order of sends, other accounts');
})().catch((error) => { console.error(error); process.exitCode = 1; });
