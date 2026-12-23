/* 건축ON 코인 카드 결제 (코페이 온라인 인증결제)
   흐름: ① 브라우저 → POST /api/pay (주문 생성 + hashKey) → ② 코페이 결제창(SDK) → ③ 코페이가 /api/pay-return 으로 인증 결과 전달
        → ④ 서버가 코페이에 승인 요청 → ⑤ 승인 금액을 주문과 대조한 뒤 서버에서 코인 충전
   mkey 는 서버에만 둔다(환경변수 KORPAY_MID / KORPAY_MKEY). 둘 중 하나라도 없으면 결제 기능은 꺼진 상태로 남는다. */
const crypto = require('crypto');
const kon = require('./kon.js');
const L = kon._lib;
const guard = kon._guard;
const BASE = 'https://payments.korpay.com/v1';
const SDK = 'https://payments.korpay.com/js/korpay-sdk.js';
const PLANS = { one: { name: '1코인', price: 6000, n: 1 }, p10: { name: '10코인', price: 54000, n: 10 }, p20: { name: '20코인', price: 96000, n: 20 } };
const vatOf = (w) => Math.round(w * 0.1), payOf = (w) => w + vatOf(w);
const conf = () => ({ mid: String(process.env.KORPAY_MID || '').trim(), mkey: String(process.env.KORPAY_MKEY || '').trim() });
/* KORPAY_LIVE=1 을 넣어야 켜진다. 정산 검증이 끝나기 전에 실수로 실결제가 열리지 않게 하는 스위치 */
const payOn = () => { const c = conf(); return !!(c.mid && c.mkey) && String(process.env.KORPAY_LIVE || '').trim() === '1'; };
const key = (ord) => 'kon:pay:' + ord;
/* hashKey 표기 방식: 코페이 가이드에는 'SHA-256 인코딩한 값'이라고만 되어 있어 16진수인지 base64 인지 적혀 있지 않다.
   그래서 결제창이 'HASH KEY 불일치(E003)'로 돌려보내면 다음 표기로 자동으로 넘어가고, 통과한 표기를 기억한다. */
const HASH_KINDS = ['hex', 'base64', 'HEX', 'base64url'];
const HKEY = 'kon:payhash';
function hashOf(kind, text) { const h = crypto.createHash('sha256').update(text, 'utf8'); return kind === 'base64' ? h.digest('base64') : kind === 'base64url' ? h.digest('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : kind === 'HEX' ? h.digest('hex').toUpperCase() : h.digest('hex'); }
async function hashState(store) { const v = L.parse(await store.call(['GET', HKEY])) || {}; const forced = HASH_KINDS.indexOf(String(process.env.KORPAY_HASH || '').trim()); return { i: forced >= 0 ? forced : (Number.isInteger(v.i) && v.i >= 0 && v.i < HASH_KINDS.length ? v.i : 0), ok: !!v.ok || forced >= 0, tried: Array.isArray(v.tried) ? v.tried : [] }; }
function ediDate(t) { const d = new Date(t + 9 * 3600 * 1000), z = (n) => String(n).padStart(2, '0'); return d.getUTCFullYear() + z(d.getUTCMonth() + 1) + z(d.getUTCDate()) + z(d.getUTCHours()) + z(d.getUTCMinutes()) + z(d.getUTCSeconds()); }
function originOf(req) { const h = req.headers || {}, host = String(h['x-forwarded-host'] || h.host || '').split(',')[0].trim(), proto = String(h['x-forwarded-proto'] || 'https').split(',')[0].trim(); return host ? proto + '://' + host : ''; }
async function plog(store, o) { try { o.at = L.kst(Date.now()); await store.call(['LPUSH', 'kon:paylog', JSON.stringify(o)]); await store.call(['LTRIM', 'kon:paylog', '0', '299']); } catch (e) { /* 기록 실패는 결제 처리에 영향 없음 */ } }
async function tellAdmin(text) { try { const to = [...new Set(String(process.env.ADMIN_PHONES || '').split(',').map(L.mobile).filter(Boolean))].slice(0, 5); if (to.length) await L.sendSms([{ kind: '결제→관리자', to, text }]); } catch (e) { /* 알림 실패 무시 */ } }

// ① 주문 생성
async function init(store, body, origin) {
    if (!payOn()) return { status: 503, j: { ok: false, error: '카드 결제가 아직 연결되지 않았어요' } };
    const pid = String((body && body.pid) || ''), planId = String((body && body.plan) || ''), plan = PLANS[planId];
    if (!pid || !plan) return { status: 400, j: { ok: false, error: '상품을 다시 골라주세요' } };
    if (!origin) return { status: 400, j: { ok: false, error: '주소를 확인할 수 없어요' } };
    const pa = (await L.hget(store, L.K.P, [pid]))[pid];
    if (!pa || pa._del) return { status: 404, j: { ok: false, error: '사무소를 찾을 수 없어요' } };
    if (typeof pa.credit !== 'number') return { status: 400, j: { ok: false, error: '코인을 쓰지 않는 사무소예요' } };
    const now = Date.now(), rk = 'kon:payrl:' + pid + ':' + new Date(now).toISOString().slice(0, 13);
    const n = +(await store.call(['INCR', rk])) || 0; if (n === 1) await store.call(['EXPIRE', rk, '7200']);
    if (n > 20) return { status: 429, j: { ok: false, error: '결제 시도가 너무 많아요 · 잠시 뒤 다시 해주세요' } };
    const c = conf(), amount = payOf(plan.price), ord = 'KON' + now.toString(36).toUpperCase() + crypto.randomBytes(5).toString('hex').toUpperCase(), ed = ediDate(now);
    const hs = await hashState(store), hashKey = hashOf(HASH_KINDS[hs.i], c.mid + ed + amount + c.mkey);
    const order = { ord, pid, plan: planId, name: plan.name, price: plan.price, n: plan.n, amount, st: 'ready', at: L.kst(now), ts: now, hv: hs.i };
    await store.call(['SET', key(ord), JSON.stringify(order), 'EX', '7200']);
    return { status: 200, j: { ok: true, base: BASE, sdk: SDK, data: { merchantId: c.mid, productName: '건축ON ' + plan.name, orderNumber: ord, amount, payMethod: 'card', returnUrl: origin + '/api/pay-return', ediDate: ed, hashKey } } };
}

// ⑤ 코인 충전: 사무소 잔액 + 내역, 구매 기록을 서버에서 직접 쓴다
async function credit(store, o) {
    return L.withLock(store, async () => {
        const pa = (await L.hget(store, L.K.P, [o.pid]))[o.pid];
        if (!pa || pa._del || typeof pa.credit !== 'number') throw new Error('충전할 사무소 없음');
        const now = Date.now(), at = L.kst(now), bid = 'b' + o.ord.toLowerCase();
        // 잔액 증가와 '이 주문은 충전했음' 표식(paid)을 같은 사무소 기록 한 번의 쓰기에 담는다. 뒤의 구매 기록 저장이 실패해 다시 처리되어도 잔액은 두 번 오르지 않는다.
        const paid = Array.isArray(pa.paid) ? pa.paid : [];
        if (!paid.includes(o.ord)) {
            pa.credit += o.n;
            pa.paid = paid.concat([o.ord]).slice(-100);
            pa.coinLog = [{ at, d: o.n, why: (o.name + ' 카드 결제 · 충전').slice(0, 60), by: '카드 결제(자동)', bal: pa.credit }].concat(Array.isArray(pa.coinLog) ? pa.coinLog : []).slice(0, 200);
            pa._u = now;
            await store.call(['HSET', L.K.P, String(o.pid), JSON.stringify(pa)]);
        }
        const m = L.mergeMisc(L.parse(await store.call(['GET', L.K.M])) || {}, null);
        if (m.buys.some((x) => String(x.id) === bid)) { await store.call(['INCR', L.K.V]); return pa.credit; }
        m.buys.unshift({ id: bid, pid: pa.id, plan: o.plan, name: o.name, price: o.price, n: o.n, pay: 'card', tx: '', vat: vatOf(o.price), total: o.amount, agree: o.at, at: o.at, st: '충전 완료', done: at, auto: true, tid: String(o.tid || ''), appr: String(o.appr || ''), card: String(o.card || '') });
        m.buys = m.buys.slice(0, 500);
        await store.call(['SET', L.K.M, JSON.stringify(m)]);
        await store.call(['INCR', L.K.V]);
        return pa.credit;
    });
}

// ③④ 인증 결과 수신 → 승인 요청 → 충전. 돌려주는 값은 이동할 주소
async function ret(store, form, fetchFn) {
    form = form && typeof form === 'object' ? form : {};
    const fail = (msg) => ({ to: '/#payfail=' + encodeURIComponent(String(msg || '결제에 실패했어요').slice(0, 90)) });
    const ord = String(form.orderNumber || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 40);
    const o = ord ? L.parse(await store.call(['GET', key(ord)])) : null;
    if (!o) return fail('주문 정보를 찾을 수 없어요 · 다시 시도해 주세요');
    if (o.st === 'paid') return { to: '/#paid=' + ord };
    if (o.st === 'confirmed') { return (await settle(store, o)) ? { to: '/#paid=' + ord } : { to: '/#paid=' + ord }; }
    const c = conf(), code = String(form.resultCode || ''), pk = String(form.paymentKey || '');
    // 표기 방식 자동 맞추기: E003 이면 다음 방식으로, 그 밖의 응답이면(해시는 통과) 지금 방식을 확정
    try {
        const hs = await hashState(store), msgTxt = String(form.message || '');
        if ((code === 'E003' || /HASH/i.test(msgTxt)) && !hs.ok && Number.isInteger(o.hv)) {
            const tried = [...new Set(hs.tried.concat([o.hv]))];
            await plog(store, { t: '해시 불일치', ord, kind: HASH_KINDS[o.hv] });
            if (tried.length >= HASH_KINDS.length) { await store.call(['SET', HKEY, JSON.stringify({ i: 0, ok: false, tried: [] })]); return fail('가맹점 키가 맞지 않아요 · Vercel 의 KORPAY_MID, KORPAY_MKEY 값을 코페이에서 받은 그대로 다시 넣어주세요'); }
            const next = HASH_KINDS.findIndex((_, i) => !tried.includes(i));
            if (o.hv === hs.i) await store.call(['SET', HKEY, JSON.stringify({ i: next, ok: false, tried })]);
            return fail('결제 연결 방식을 바꿨어요 · 한 번 더 눌러주세요 (' + tried.length + '/' + HASH_KINDS.length + ')');
        }
        if (code !== 'E003' && !/HASH/i.test(msgTxt) && !hs.ok && Number.isInteger(o.hv) && o.hv === hs.i) await store.call(['SET', HKEY, JSON.stringify({ i: o.hv, ok: true, tried: [] })]);
    } catch (e) { /* 표기 기억 실패는 결제 처리에 영향 없음 */ }
    if (code !== '0000' || !pk) { await plog(store, { t: '인증 실패', ord, code, msg: String(form.message || '').slice(0, 80) }); return fail(code === 'E111' ? '결제를 취소했어요' : (String(form.message || '') || '카드 인증에 실패했어요')); }
    if (String(form.merchantId || '') !== c.mid || +form.amount !== o.amount) { await plog(store, { t: '인증값 불일치', ord, amount: String(form.amount || '') }); return fail('결제 정보가 주문과 달라요 · 다시 시도해 주세요'); }
    if ((await store.call(['SET', 'kon:paylock:' + ord, '1', 'NX', 'EX', '180'])) !== 'OK') return fail('결제를 처리하고 있어요 · 잠시 뒤 코인 내역을 봐주세요');
    let j = null;
    try { const r = await (fetchFn || fetch)(BASE + '/payments/confirm?paymentKey=' + encodeURIComponent(pk), { method: 'POST', headers: { Accept: 'application/json' } }); j = await r.json(); }
    catch (e) { await plog(store, { t: '승인 응답 없음', ord, err: String((e && e.message) || e).slice(0, 100) }); await tellAdmin('[건축ON] 카드 승인 결과를 확인하지 못했어요. 코페이 관리자에서 주문 ' + ord + ' 을 확인해 주세요.'); return fail('승인 결과를 확인하지 못했어요 · 카드 승인 문자를 받으셨다면 문의해 주세요'); }
    if (!j || String(j.resultCode) !== '3001') { await plog(store, { t: '승인 실패', ord, code: String((j && j.resultCode) || ''), msg: String((j && j.message) || '').slice(0, 80) }); return fail((j && j.message) || '카드 승인에 실패했어요'); }
    o.tid = String(j.tid || ''); o.appr = String((j.card && j.card.approvalNumber) || ''); o.card = String((j.card && j.card.cardNumber) || ''); o.approvedAt = String(j.approvedAt || '');
    if (+j.amount !== o.amount || String(j.orderNumber || '') !== ord) {
        o.st = 'mismatch'; await store.call(['SET', key(ord), JSON.stringify(o), 'EX', String(90 * 86400)]);
        await plog(store, { t: '승인 금액 불일치', ord, tid: o.tid, amount: String(j.amount) });
        await tellAdmin('[건축ON] 카드 승인 금액이 주문과 달라 충전하지 않았어요. 주문 ' + ord + ' · 거래 ' + o.tid + ' 확인 후 취소해 주세요.');
        return fail('승인 금액이 주문과 달라 충전하지 않았어요 · 바로 확인해 드릴게요');
    }
    o.st = 'confirmed'; await store.call(['SET', key(ord), JSON.stringify(o), 'EX', String(90 * 86400)]);
    if (await settle(store, o, true)) return { to: '/#paid=' + ord };
    await tellAdmin('[건축ON] 카드 결제는 승인됐는데 코인 충전이 끝나지 않았어요. 주문 ' + ord + ' · ' + o.name + ' · 고객이 코인 화면을 다시 열면 자동으로 다시 시도해요. 계속 안 되면 관리자 화면에서 직접 충전해 주세요.');
    return { to: '/#paid=' + ord }; // 화면이 서버에 주문 상태를 물어보고 '확인 중'으로 안내한다
}

// 승인된 주문의 충전을 끝낸다. 저장이 붐비거나 실패하면 몇 번 다시 시도하고, 그래도 안 되면 '승인됨(confirmed)'으로 남겨 다음 조회 때 이어서 처리한다.
async function settle(store, o, first) {
    for (let i = 0; i < 3; i++) {
        try {
            const bal = await credit(store, o);
            o.st = 'paid'; await store.call(['SET', key(o.ord), JSON.stringify(o), 'EX', String(90 * 86400)]);
            await plog(store, { t: '충전 완료', ord: o.ord, pid: o.pid, n: o.n, amount: o.amount, tid: o.tid });
            if (first) await tellAdmin('[건축ON] 카드 결제 ' + o.amount.toLocaleString('ko-KR') + '원 · ' + o.name + ' 자동 충전 완료 (잔액 ' + bal + '코인)');
            return true;
        } catch (e) {
            if (i === 2) await plog(store, { t: '충전 미완료(결제는 승인)', ord: o.ord, pid: o.pid, n: o.n, tid: o.tid, err: String((e && e.message) || e).slice(0, 100) });
            else await new Promise((r) => setTimeout(r, 300 + i * 500));
        }
    }
    return false;
}

// 8. 화면이 '정말 충전됐는지' 물어보는 창구. 승인만 되고 충전이 덜 끝난 주문은 여기서 이어서 처리한다.
async function status(store, ordRaw) {
    const ord = String(ordRaw || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 40);
    const o = ord ? L.parse(await store.call(['GET', key(ord)])) : null;
    if (!o) return { ok: true, st: 'none' };
    if (o.st === 'confirmed') await settle(store, o);
    return { ok: true, st: o.st === 'paid' ? 'paid' : o.st === 'confirmed' ? 'confirmed' : o.st === 'mismatch' ? 'mismatch' : 'ready', n: o.n, name: o.name };
}

async function handler(req, res, storeOverride) {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'GET') {
        const q = (req.query && req.query.o) || (String(req.url || '').match(/[?&]o=([A-Za-z0-9]+)/) || [])[1];
        // 진단: 키 값 자체는 내보내지 않고, 길이와 지문(해시 앞 8자)만 보여준다. 코페이에서 받은 값과 같은지 비교하는 용도
        if ((req.query && req.query.diag) || /[?&]diag=/.test(String(req.url || ''))) {
            // 관리자로 로그인한 브라우저에서만 보인다
            { const u0 = process.env.KV_REST_API_URL, t0 = process.env.KV_REST_API_TOKEN, s0 = storeOverride || (u0 && t0 ? L.makeStore(u0, t0) : null); let adm = false; try { adm = !!(s0 && (await guard.open(s0, req, res)).adm); } catch (e) { adm = false; } if (!adm) return res.status(401).json({ ok: false, error: '관리자로 로그인한 뒤 열어주세요' }); }
            const rm = String(process.env.KORPAY_MID || ''), rk = String(process.env.KORPAY_MKEY || ''), fp = (v) => (v ? crypto.createHash('sha256').update(v, 'utf8').digest('hex').slice(0, 8) : '');
            return res.status(200).json({ ok: true, on: payOn(), mid: { len: rm.trim().length, fp: fp(rm.trim()), space: rm !== rm.trim() }, mkey: { len: rk.trim().length, fp: fp(rk.trim()), space: rk !== rk.trim(), inner: /\s/.test(rk.trim()), quote: /^["']|["']$/.test(rk.trim()), eq: /=+$/.test(rk.trim()) }, live: String(process.env.KORPAY_LIVE || ''), hash: String(process.env.KORPAY_HASH || '') });
        }
        if (!q) return res.status(200).json({ ok: true, on: payOn() });
        const u = process.env.KV_REST_API_URL, t = process.env.KV_REST_API_TOKEN, st = storeOverride || (u && t ? L.makeStore(u, t) : null);
        if (!st) return res.status(503).json({ ok: false });
        try { return res.status(200).json(await status(st, q)); } catch (e) { return res.status(200).json({ ok: true, st: 'confirmed' }); }
    }
    if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST만 지원합니다' });
    { const o = String(req.headers.origin || ''), h = String(req.headers['x-forwarded-host'] || req.headers.host || ''); if (o && h && o.replace(/^https?:\/\//, '') !== h) return res.status(403).json({ ok: false, error: '허용되지 않은 요청입니다' }); }
    const url = process.env.KV_REST_API_URL, token = process.env.KV_REST_API_TOKEN;
    const store = storeOverride || (url && token ? L.makeStore(url, token) : null);
    if (!store) return res.status(503).json({ ok: false, error: '공용 저장소가 연결되지 않았어요' });
    try { let body = req.body; if (typeof body === 'string') body = L.parse(body);
        // 로그인한 사무소 본인만 결제를 시작할 수 있다
        const ss = await guard.open(store, req, res);
        if (!ss.pid || ss.pid !== String((body && body.pid) || '')) return res.status(401).json({ ok: false, error: '사무소로 다시 로그인한 뒤 결제해 주세요' });
        const r = await init(store, body || {}, originOf(req)); return res.status(r.status).json(r.j); }
    catch (e) { console.error('결제 주문 생성 오류:', e && e.message); return res.status(500).json({ ok: false, error: '결제를 시작하지 못했어요 · 잠시 뒤 다시 해주세요' }); }
}
module.exports = handler;
module.exports._pay = { init, ret, credit, settle, status, payOn, ediDate, PLANS, payOf, hashOf, HASH_KINDS };
