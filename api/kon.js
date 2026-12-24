// 건축ON 공용 저장소 (베타)
//
// 여러 사람의 휴대폰·PC가 같은 요청·제안·코인·사무소 정보를 보도록 서버(Upstash Redis)에 모아 둡니다.
// 필요 환경변수 (Vercel): KV_REST_API_URL, KV_REST_API_TOKEN (계산기에서 쓰던 저장소 그대로), ADMIN_PASSWORD
//
// GET  /api/kon?a=pull&v=<마지막으로 받은 버전>   → 전체 상태 (버전이 같으면 {same:true})
// POST /api/kon {a:'push', leads, partners, misc} → 바뀐 것만 보내면 서버가 합친 뒤 전체 상태 반환
// POST /api/kon {a:'admin', password}             → 관리자 비밀번호 확인
// POST /api/kon {a:'reset', password}             → 전체 비우기 (관리자, 테스트 초기화용)
//
// v138: 서버가 로그인(사무소 코드·휴대폰 인증·카카오·관리자)을 확인하고, 보는 사람에 따라 자료를 걸러서 내려준다.
//       올라오는 변경도 본인 것만 받는다. 규칙은 api/_guard.js 에 있다.
// POST /api/kon {a:'plogin', code} · {a:'kklogin'} · {a:'kklink'} · {a:'logout', what:'p'|'a'|'c'}

const K = { L: 'kon:L', P: 'kon:P', M: 'kon:M', V: 'kon:V', LOCK: 'kon:lock' };
const MAX_PROPS = 5;
const COUNTERS = ['credit', 'sent', 'chosen', 'won'];
const SET_ONCE = ['opened', 'chosen', 'ret', 'retAt', 'retBy', 'refunded', 'canceled'];

function parse(s) { try { return JSON.parse(s); } catch (e) { return null; } }

/* ---------- 합치기 규칙 ---------- */

// 제안 한 건: 한 번 정해지면 안 바뀌는 값(열람·선택·반환)은 어느 쪽이든 있는 값을 유지
function mergeProp(a, b) {
    const o = Object.assign({}, a, b);
    SET_ONCE.forEach(k => { if (o[k] == null || o[k] === '' || o[k] === false) { if (a[k] != null && a[k] !== '') o[k] = a[k]; } });
    ['charged', 'cch'].forEach(k => { if (+a[k] > 0 && !(+o[k] > 0)) o[k] = a[k]; });
    return o;
}

// 요청 한 건. refunds: 자리가 없어 빠진 제안의 코인 반환 목록 [{pid, n}]
function mergeLead(stored, inc, refunds, ev) {
    if (!stored) {
        if (ev && !inc._del) ev.push({ t: 'lead', lead: inc });
        const o = Object.assign({}, inc);
        o.props = capProps(Array.isArray(inc.props) ? inc.props : [], [], refunds);
        o.log = Array.isArray(inc.log) ? inc.log : [];
        return o;
    }
    if (stored._del) return stored;
    if (inc._del) return { id: stored.id, _del: 1, _u: inc._u || Date.now() };
    const newer = (inc._u || 0) >= (stored._u || 0);
    const o = newer ? Object.assign({}, stored, inc) : Object.assign({}, inc, stored);
    // 사진은 한쪽에만 있으면 그쪽 것을 유지
    if (!(Array.isArray(o.photos) && o.photos.length)) o.photos = (stored.photos && stored.photos.length) ? stored.photos : (inc.photos || []);
    // 제안: id 기준으로 합침
    const sp = Array.isArray(stored.props) ? stored.props : [], ip = Array.isArray(inc.props) ? inc.props : [];
    const kept = sp.map(p => { const q = ip.find(x => x && x.id === p.id); return q ? mergeProp(p, q) : p; });
    const fresh = ip.filter(p => p && p.id && !sp.some(x => x.id === p.id));
    o.props = capProps(kept, fresh, refunds);
    // 과금: 저장된 기록에서 처음 '열람'·'상담'으로 바뀌는 순간에만 서버가 차감한다. 같은 제안을 여러 기기에서 열어도 한 번만 잡힌다.
    o.props.forEach(p => {
        const was = sp.find(x => x.id === p.id); if (!was) return;
        const coin = Math.min(9, Math.max(1, Math.round(+was.coin || +p.coin || 1)));
        if (p.pay === 'open' || was.pay === 'open') {
            if (was.opened) { if (+was.charged > 0) p.charged = was.charged; }
            else if (p.opened) { p.charged = coin; if (mergeLead.charges) mergeLead.charges.push({ pid: p.partnerId, n: coin, k: '열람', why: '제안 열람', lead: o }); }
        }
        if (was.chosen) { if (+was.cch > 0) p.cch = was.cch; }
        else if (p.chosen) { p.cch = coin; if (mergeLead.charges) mergeLead.charges.push({ pid: p.partnerId, n: coin, k: '상담', why: '상담 시작', lead: o, chosen: true }); }
    });
    if (ev) {
        o.props.forEach(p => {
            const was = sp.find(x => x.id === p.id);
            if (!was) ev.push({ t: 'prop', lead: o, prop: p });
            else if (!was.chosen && p.chosen) ev.push({ t: 'chosen', lead: o, prop: p });
            /* v124: 열람만 했을 때는 사무소에 알리지 않는다 (회의 결정) */
        });
    }
    // 기록: 합집합 (저장된 순서 유지 + 새 줄 뒤에)
    const sl = Array.isArray(stored.log) ? stored.log : [], seen = new Set(sl.map(x => JSON.stringify(x)));
    o.log = sl.concat((Array.isArray(inc.log) ? inc.log : []).filter(x => !seen.has(JSON.stringify(x))));
    // 단계는 뒤로 가지 않게
    const ST = ['미처리', '제안중', '상담중', '계약', '종료'];
    const si = ST.indexOf(stored.stage), ii = ST.indexOf(inc.stage);
    if (si >= 0 && ii >= 0 && !newer) o.stage = ST[Math.max(si, ii)];
    if (o.props.length && o.stage === '미처리') o.stage = '제안중';
    if (o.props.some(p => p && p.chosen && !p.ret) && (o.stage === '미처리' || o.stage === '제안중')) o.stage = '상담중';
    return o;
}

// 최대 5곳 · 사무소당 1건. 넘치는 새 제안은 빼고 차감된 코인을 돌려줌
function capProps(kept, fresh, refunds) {
    const out = kept.slice();
    fresh.forEach(p => {
        const dup = out.some(x => x.partnerId && x.partnerId === p.partnerId);
        if (dup || out.length >= MAX_PROPS) {
            if (refunds && p.partnerId && +p.charged > 0) refunds.push({ pid: p.partnerId, n: +p.charged });
        } else out.push(p);
    });
    return out;
}

// 사무소 한 곳. 코인·제안 수 같은 숫자는 "증감"으로 받아 더함 (동시에 충전·차감돼도 안 사라지게)
function mergePartner(stored, inc, delta, ch) {
    if (!stored) { const n = Object.assign({}, inc); delete n.paid; return n; }
    if (stored._del) return stored;
    if (inc && inc._del) return { id: stored.id, _del: 1, _u: inc._u || Date.now() };
    const newer = inc && (inc._u || 0) >= (stored._u || 0);
    let o;
    if (inc && Array.isArray(ch)) {
        // 새 방식: 그 기기가 실제로 바꾼 항목만 반영한다. 오래된 화면이 다른 항목(직원 코드, 포트폴리오 등)을 옛 값으로 되돌리지 못한다.
        o = Object.assign({}, stored);
        ch.slice(0, 60).forEach(k => { k = String(k); if (COUNTERS.includes(k) || k === 'coinLog' || k === 'paid' || k === 'id') return; if (inc[k] === undefined) delete o[k]; else o[k] = inc[k]; });
        o._u = Math.max(stored._u || 0, inc._u || 0);
    } else o = inc ? (newer ? Object.assign({}, stored, inc) : Object.assign({}, inc, stored)) : Object.assign({}, stored);
    if (stored.paid !== undefined) o.paid = stored.paid; else delete o.paid; // 결제 충전 표식은 서버만 쓴다
    COUNTERS.forEach(k => {
        if (typeof stored[k] === 'number') o[k] = stored[k] + ((delta && +delta[k]) || 0);
        else if (inc && newer && inc[k] !== undefined) o[k] = inc[k];
        else o[k] = stored[k];
    });
    // 무제한 ↔ 숫자 전환은 관리자가 바꾼 최신 값 그대로
    if (inc && newer && typeof inc.credit !== typeof stored.credit && inc.credit !== undefined) o.credit = inc.credit;
    const sl = Array.isArray(stored.coinLog) ? stored.coinLog : [], seen = new Set(sl.map(x => JSON.stringify(x)));
    o.coinLog = sl.concat(((inc && Array.isArray(inc.coinLog)) ? inc.coinLog : []).filter(x => !seen.has(JSON.stringify(x)))).slice(-200);
    return o;
}

// 그 밖의 목록(가입 문의·구매 신청·관리자·소속 건축사·연락처 공개 권한)
function mergeMisc(m, ops) {
    m = m && typeof m === 'object' ? m : {};
    ['apps', 'adminReq', 'admins', 'buys'].forEach(k => {
        let list = Array.isArray(m[k]) ? m[k] : [];
        const op = ops && ops[k];
        if (op) {
            (op.up || []).forEach(it => { if (!it || it.id == null) return; const i = list.findIndex(x => String(x.id) === String(it.id)); if (i >= 0) { if (list[i] && list[i]._o && !it._o) it = Object.assign({}, it, { _o: list[i]._o }); list[i] = it; } else list.unshift(it); });
            if (Array.isArray(op.del) && op.del.length) list = list.filter(x => !op.del.map(String).includes(String(x.id)));
        }
        m[k] = list.slice(0, 500);
    });
    const g = new Set(Array.isArray(m.grants) ? m.grants.map(String) : []);
    if (ops && ops.grants && Array.isArray(ops.grants.add)) ops.grants.add.forEach(x => g.add(String(x)));
    m.grants = [...g];
    m.members = m.members && typeof m.members === 'object' ? m.members : {};
    if (ops && ops.members && ops.members.set) Object.keys(ops.members.set).forEach(pid => { m.members[pid] = ops.members.set[pid]; });
    if (ops && ops.notify) { const jn = +ops.notify.join, pj = m.notify && m.notify.join; m.notify = { on: !!ops.notify.on, kk: ops.notify.kk === true }; if (ops.notify.join !== undefined && ops.notify.join !== null && Number.isFinite(jn) && jn >= 0 && jn <= 1000) m.notify.join = Math.round(jn); else if (typeof pj === 'number') m.notify.join = pj; }
    return m;
}

/* ---------- 저장소 ---------- */

function makeStore(url, token) {
    const call = async (cmd) => {
        const r = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
        const d = await r.json();
        if (!r.ok || d.error) throw new Error(d.error || 'Redis 요청 실패 (' + r.status + ')');
        return d.result;
    };
    return { call };
}

async function readAll(store) {
    const [L, P, M, V] = await Promise.all([store.call(['HGETALL', K.L]), store.call(['HGETALL', K.P]), store.call(['GET', K.M]), store.call(['GET', K.V])]);
    const vals = (h) => { const out = []; if (Array.isArray(h)) { for (let i = 1; i < h.length; i += 2) { const o = parse(h[i]); if (o) out.push(o); } } else if (h && typeof h === 'object') { Object.keys(h).forEach(k => { const o = typeof h[k] === 'string' ? parse(h[k]) : h[k]; if (o) out.push(o); }); } return out; };
    return { leads: vals(L), partners: vals(P), misc: mergeMisc(parse(M) || {}, null), v: +V || 0 };
}

async function hget(store, key, ids) {
    if (!ids.length) return {};
    const r = await store.call(['HMGET', key].concat(ids.map(String)));
    const out = {}; ids.forEach((id, i) => { out[String(id)] = r && r[i] ? parse(r[i]) : null; });
    return out;
}

async function withLock(store, fn) {
    const me = Math.random().toString(36).slice(2);
    let got = false;
    for (let i = 0; i < 60 && !got; i++) {
        got = (await store.call(['SET', K.LOCK, me, 'NX', 'PX', '8000'])) === 'OK';
        if (!got) await new Promise(r => setTimeout(r, 100 + Math.floor(Math.random() * 60)));
    }
    // 잠금을 얻지 못했으면 저장하지 않는다. 두 요청이 같은 잔액을 읽고 덮어쓰면 한쪽 변경이 사라지기 때문이다. 호출한 쪽이 다시 시도한다.
    if (!got) { const e = new Error('다른 저장이 진행 중이에요'); e.busy = true; throw e; }
    try { return await fn(); }
    finally { if (got) { try { if ((await store.call(['GET', K.LOCK])) === me) await store.call(['DEL', K.LOCK]); } catch (e) { /* 만료에 맡김 */ } } }
}

/* ---------- 문자 알림 (관리자가 켠 경우에만) ---------- */
const crypto = require('crypto');
const guard = require('./_guard.js');
const CLIENT_MIN = 138;
const mobile = (p) => { const d = String(p || '').replace(/\D/g, ''); return /^01[016789]\d{7,8}$/.test(d) ? d : ''; };

// 한글 2바이트 기준 90바이트 이하면 단문(SMS)으로 보내 요금을 줄임
const short = (t) => { let n = 0; for (const ch of String(t)) n += ch.charCodeAt(0) > 127 ? 2 : 1; return n <= 90; };

async function sendSms(list) {
    const ak = process.env.NCP_ACCESS_KEY, sk = process.env.NCP_SECRET_KEY, sid = process.env.NCP_SERVICE_ID, from = process.env.NCP_SENDER;
    if (!ak || !sk || !sid || !from || !list.length) return 0;
    let sent = 0;
    for (const m of list.slice(0, 40)) {
        try {
            const ts = Date.now().toString(), path = '/sms/v2/services/' + sid + '/messages';
            const sig = crypto.createHmac('sha256', sk).update('POST ' + path + '\n' + ts + '\n' + ak).digest('base64');
            const r = await fetch('https://sens.apigw.ntruss.com' + path, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json; charset=utf-8', 'x-ncp-apigw-timestamp': ts, 'x-ncp-iam-access-key': ak, 'x-ncp-apigw-signature-v2': sig },
                body: JSON.stringify(Object.assign({ type: short(m.text) ? 'SMS' : 'LMS', contentType: 'COMM', countryCode: '82', from, content: m.text, messages: m.to.map(t => ({ to: t })) }, short(m.text) ? {} : { subject: '[건축ON]' }))
            });
            if (r.ok) sent += m.to.length; else { const t = await r.text().catch(() => ''); sendSms.last = 'NCP ' + r.status + ' ' + t.slice(0, 160); console.error('문자 발송 실패:', r.status, t.slice(0, 200)); }
        } catch (e) { sendSms.last = String(e && e.message); console.error('문자 발송 오류:', e && e.message); }
    }
    return sent;
}

// 알림톡 기본값 (비밀 값 아님: 서비스 식별자·채널 아이디·템플릿 코드). Vercel 환경변수로 바꿔 끼울 수 있다. 발송에는 NCP_ACCESS_KEY·NCP_SECRET_KEY 가 따로 필요하다.
const KK_DEF = { NCP_KAKAO_SERVICE_ID: 'ncp:kkobizmsg:kr:373314921467:dbym-sms', NCP_KAKAO_CHANNEL: '@건축견적계산기', NCP_KAKAO_TPL_REQUEST: 'konreq01', NCP_KAKAO_TPL_PROPOSAL: 'konprop01', NCP_KAKAO_TPL_CHOSEN: 'konchosen01', NCP_KAKAO_TPL_APPROVED: 'konjoin01' };
const kkEnv = (n) => process.env[n] || KK_DEF[n] || '';
const KK_TPL = { '새 요청→사무소': 'NCP_KAKAO_TPL_REQUEST', '제안 도착→고객': 'NCP_KAKAO_TPL_PROPOSAL', '상담 신청→사무소': 'NCP_KAKAO_TPL_CHOSEN', '가입 승인→신청자': 'NCP_KAKAO_TPL_APPROVED' };
const kkConf = () => ({ ak: process.env.NCP_ACCESS_KEY, sk: process.env.NCP_SECRET_KEY, sid: kkEnv('NCP_KAKAO_SERVICE_ID'), ch: kkEnv('NCP_KAKAO_CHANNEL'), from: process.env.NCP_SENDER });
const kkOn = () => { const c = kkConf(); return !!(c.ak && c.sk && c.sid && c.ch); };
const kkFill = (s, vars) => String(s == null ? '' : s).replace(/#\{([^}]+)\}/g, (m, key) => { const v = vars && vars[String(key).trim()]; return v == null || v === '' ? m : String(v); });
async function ncpCall(method, path, body) {
    const c = kkConf(), ts = Date.now().toString();
    const sig = crypto.createHmac('sha256', c.sk).update(method + ' ' + path + '\n' + ts + '\n' + c.ak).digest('base64');
    return fetch('https://sens.apigw.ntruss.com' + path, { method, headers: { 'Content-Type': 'application/json; charset=utf-8', 'x-ncp-apigw-timestamp': ts, 'x-ncp-iam-access-key': c.ak, 'x-ncp-apigw-signature-v2': sig }, body: body ? JSON.stringify(body) : undefined });
}
async function kkTemplate(store, code) {
    const key = 'kon:kkt:' + code;
    try { const hit = await store.call(['GET', key]); if (hit) return JSON.parse(hit); } catch (e) { /* 캐시 없음 */ }
    const c = kkConf();
    const r = await (module.exports._ncp || ncpCall)('GET', '/alimtalk/v2/services/' + c.sid + '/templates?channelId=' + encodeURIComponent(c.ch) + '&templateCode=' + encodeURIComponent(code));
    if (!r.ok) throw new Error('템플릿 조회 ' + r.status);
    const j = await r.json(), tp = Array.isArray(j) ? j[0] : (j && (j.templates ? j.templates[0] : j));
    if (!tp || !tp.content) throw new Error('템플릿 없음: ' + code);
    const st = String(tp.templateInspectionStatus || tp.inspectionStatus || '');
    if (st && !/^(COMPLETE|APPROVED)$/i.test(st)) throw new Error('템플릿 검수 전(' + st + ')'); // NCP 검수 상태: ACCEPT 접수 · REGISTER 대기 · INSPECT 처리중 · COMPLETE 완료 · REJECT 반려
    const out = { content: tp.content, buttons: (tp.buttons || []).map(b => ({ type: b.type, name: b.name, linkMobile: b.linkMobile, linkPc: b.linkPc, schemeIos: b.schemeIos, schemeAndroid: b.schemeAndroid })) };
    try { await store.call(['SET', key, JSON.stringify(out), 'EX', '600']); } catch (e) { /* 캐시 실패 무시 */ }
    return out;
}
// 한 건을 알림톡으로 보낸다. 성공하면 보낸 수, 알림톡을 쓸 수 없으면 -1 (호출한 쪽에서 문자로 보냄)
async function sendKakao(store, m) {
    const code = kkEnv(KK_TPL[m.kind] || '');
    if (!kkOn() || !code || !m.vars) return -1;
    try {
        const c = kkConf(), tp = await kkTemplate(store, code), content = kkFill(tp.content, m.vars);
        if (/#\{[^}]+\}/.test(content)) throw new Error('템플릿 변수를 채우지 못함');
        const buttons = tp.buttons.map(b => { const o = { type: b.type, name: b.name }; ['linkMobile', 'linkPc', 'schemeIos', 'schemeAndroid'].forEach(f => { if (b[f]) o[f] = kkFill(b[f], m.vars); }); return o; });
        const fo = c.from && !(sendAll.noSms && m.opt) ? { useSmsFailover: true, failoverConfig: Object.assign({ type: short(m.text) ? 'SMS' : 'LMS', from: c.from, content: m.text }, short(m.text) ? {} : { subject: '[건축ON]' }) } : { useSmsFailover: false };
        const body = { plusFriendId: c.ch, templateCode: code, messages: m.to.map(to => Object.assign({ countryCode: '82', to, content }, buttons.length ? { buttons } : {}, fo)) };
        const r = await (module.exports._ncp || ncpCall)('POST', '/alimtalk/v2/services/' + c.sid + '/messages', body);
        if (!r.ok) { const tx = await r.text().catch(() => ''); throw new Error('NCP ' + r.status + ' ' + tx.slice(0, 140)); }
        try { const j = await r.json(); sendKakao.rid = String((j && j.requestId) || ''); } catch (e) { /* 요청번호 없이도 발송은 됨 */ }
        return m.to.length;
    } catch (e) { sendKakao.last = String(e && e.message); console.error('알림톡 발송 실패 → 문자로 대체:', sendKakao.last); return -1; }
}
// 알림을 보낸다: 알림톡이 설정된 종류는 알림톡으로, 아니면(또는 실패하면) 문자로
async function sendAll(store, list) {
    let sent = 0;
    for (const m of list) {
        sendKakao.last = ''; sendSms.last = '';
        sendKakao.rid = '';
        let n = sendAll.noKk || (module.exports._sms && !module.exports._ncp) ? -1 : await sendKakao(store, m), via = '알림톡';
        const kerr = sendKakao.last;
        if (n < 0 && sendAll.noSms && m.opt) { await smsLog(store, { t: (m.kind || '알림') + ' · 건너뜀', to: m.to.map(maskP).join(', '), ok: false, why: (kerr ? '알림톡 실패(' + kerr + ') · ' : (sendAll.noKk ? '' : '알림톡 미발송 · ')) + '문자 알림이 꺼져 있음' }); continue; }
        if (n < 0) { via = '문자'; n = await (module.exports._sms || sendSms)([m]); }
        sent += n;
        await smsLog(store, { t: (m.kind || '알림') + ' · ' + via, to: m.to.map(maskP).join(', '), ok: via === '알림톡' ? true : (n > 0 && !sendSms.last), rid: via === '알림톡' ? (sendKakao.rid || '') : '', why: via === '알림톡' ? '' : ((kerr ? '알림톡 실패(' + kerr + ') → 문자 ' : '') + (sendSms.last || '')) });
    }
    return sent;
}

// 관리자 화면용: 템플릿마다 실제 검수 통과 여부를 확인해서 알려준다 (코드가 입력돼 있다는 것만으로 '연결됨'이라 하지 않는다)
async function kkStatus(store) {
    const on = kkOn(), kinds = Object.keys(KK_TPL).filter(kd => !!kkEnv(KK_TPL[kd]));
    const st = [];
    if (on) await Promise.all(kinds.map(async kd => { const code = kkEnv(KK_TPL[kd]); try { await kkTemplate(store, code); st.push({ kind: kd, code, ok: true }); } catch (e) { st.push({ kind: kd, code, ok: false, why: String((e && e.message) || e).slice(0, 80) }); } }));
    st.sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind));
    return { on, tpl: on ? st.filter(x => x.ok).map(x => x.kind) : [], st, codes: kinds.length, last: String(sendKakao.last || '').slice(0, 120) };
}
// 알림톡이 실제로 도착했는지 NCP에 물어본다 (접수는 됐지만 카카오에서 실패하는 경우를 잡기 위함)
async function kkResult(rid) {
    try {
        const c = kkConf(), call = module.exports._ncp || ncpCall;
        const r = await call('GET', '/alimtalk/v2/services/' + c.sid + '/messages?requestId=' + encodeURIComponent(rid));
        if (!r.ok) return '결과 조회 실패 (' + r.status + ')';
        const j = await r.json(), m = (j.messages || [])[0];
        if (!m) return '결과 없음';
        let out = '접수: ' + String(m.requestStatusDesc || m.requestStatusName || '-');
        if (m.messageId) {
            const r2 = await call('GET', '/alimtalk/v2/services/' + c.sid + '/messages/' + encodeURIComponent(m.messageId));
            if (r2.ok) { const d = await r2.json(); out += ' · 도착: ' + String(d.messageStatusDesc || d.messageStatusName || '-'); if (d.failover && (d.failover.statusName || d.failover.statusDesc)) out += ' · 문자 대체: ' + String(d.failover.statusDesc || d.failover.statusName); }
        }
        return out.slice(0, 200);
    } catch (e) { return '결과 조회 오류'; }
}
const maskP = (p) => String(p).replace(/^(\d{3})\d+(\d{4})$/, '$1-****-$2');
async function smsLog(store, o) { try { o.at = kst(Date.now()); await store.call(['LPUSH', 'kon:smslog', JSON.stringify(o)]); await store.call(['LTRIM', 'kon:smslog', '0', '29']); } catch (e) { /* 기록 실패는 무시 */ } }

function buildSms(events, partners, origin) {
    const out = [];
    const tn = (l) => String((l.brief && l.brief.tname) || '견적 요청').slice(0, 20), rg = (l) => String(l.region || '').slice(0, 24) || '지역 미입력';
    const what = (l) => tn(l) + ' · ' + String(l.region || '').slice(0, 24);
    const V = (l, x) => Object.assign({ '업무': tn(l), '지역': rg(l), '요청번호': String(l.id) }, x || {});
    events.slice(0, 20).forEach(e => {
        if (e.t === 'lead') {
            const to = [...new Set(partners.filter(p => p && !p._del && p.on && !p.smsOff).map(p => mobile(p.phone)).filter(Boolean))].slice(0, 50);
            if (to.length) out.push({ kind: '새 요청→사무소', to, vars: V(e.lead), text: '[건축ON] 새 견적 요청이 들어왔어요.\n' + what(e.lead) + '\n최대 5곳까지 제안할 수 있어요.\n요청서 보기: ' + origin + '/#req=' + e.lead.id });
        } else if (e.t === 'prop') {
            const to = mobile(e.lead.phone);
            if (to) out.push({ kind: '제안 도착→고객', to: [to], vars: V(e.lead, { '사무소명': String(e.prop.p || '건축사사무소').slice(0, 30) }), text: '[건축ON] ' + String(e.prop.p || '건축사사무소').slice(0, 30) + '에서 제안이 도착했어요.\n' + what(e.lead) + '\n받은 제안 보기: ' + origin + '/' });
        } else if (e.t === 'chosen') {
            const pa = partners.find(p => p && String(p.id) === String(e.prop.partnerId)), to = pa && !pa.smsOff ? mobile(pa.phone) : '';
            if (to) out.push({ kind: '상담 신청→사무소', to: [to], vars: V(e.lead), text: '[건축ON] 고객이 귀사 제안에 상담을 신청했어요.\n' + what(e.lead) + '\n사무소 로그인 > 내 현황에서 고객 연락처를 확인해 주세요.\n' + origin + '/' });
        }
        else if (e.t === 'buy' || e.t === 'appnew') {
            const to = [...new Set(String(process.env.ADMIN_PHONES || '').split(',').map(mobile).filter(Boolean))].slice(0, 5);
            if (!to.length) return;
            if (e.t === 'buy') { const pa = partners.find(p => p && String(p.id) === String(e.buy.pid)); out.push({ kind: '구매 신청→관리자', to, text: '[건축ON 관리자] 코인 구매 신청\n' + String((pa && pa.name) || '사무소').slice(0, 30) + ' · ' + String(e.buy.name || '').slice(0, 12) + ' · ' + (Number(e.buy.total) || 0).toLocaleString('ko-KR') + '원 (' + (e.buy.pay === 'bank' ? '계좌이체' : '카드') + ')\n관리자 > 파트너에서 확인해 주세요.' }); }
            else out.push({ kind: '가입 문의→관리자', to, text: '[건축ON 관리자] 새 가입 문의\n' + String(e.app.office || '').slice(0, 30) + ' · ' + String(e.app.ceo || '').slice(0, 12) + '\n관리자 > 파트너에서 승인해 주세요.' });
        }
        else if (e.t === 'opened') {
            const pa = partners.find(p => p && String(p.id) === String(e.prop.partnerId)), to = pa && !pa.smsOff ? mobile(pa.phone) : '';
            if (to) out.push({ kind: '제안 열람→사무소', to: [to], text: '[건축ON] 고객이 귀사 제안을 열어봤어요.\n' + what(e.lead) + '\n상담을 신청하면 다시 알려드려요.\n' + origin + '/' });
        }
        else if (e.t === 'app') {
            const a = e.app, to = mobile(a.phone), nm = String(a.office || '사무소').slice(0, 30);
            if (!to) return;
            if (a.status === '승인') { const pa = partners.find(p => p && String(p.id) === String(a.pid)); out.push({ kind: '가입 승인→신청자', to: [to], vars: pa && pa.code ? { '사무소명': nm, '코드': String(pa.code) } : null, text: '[건축ON] ' + nm + ' 가입이 승인되었습니다.' + (pa && pa.code ? '\n아래 링크를 누르면 바로 로그인됩니다.\n' + origin + '/#c=' + pa.code + '\n(사무소 코드: ' + pa.code + ')' : '\n' + origin + '/') }); }
            else out.push({ kind: '가입 반려→신청자', to: [to], text: '[건축ON] ' + nm + ' 가입 신청이 반려되었습니다.' + (a.reason ? '\n사유: ' + String(a.reason).slice(0, 60) : '') + '\n문의는 건축ON 카카오톡 채널로 부탁드립니다.' });
        }
    });
    return out;
}

async function push(store, body, origin, sess) {
    return withLock(store, async () => {
        const base = await readAll(store);
        sess = sess || { sid: 'test', ph: [], kid: '', pid: '', role: '', sc: '', adm: 0, open: true };
        const inL = (Array.isArray(body.leads) ? body.leads : []).filter(x => x && x.id != null).slice(0, 200);
        const inP = (Array.isArray(body.partners) ? body.partners : []).filter(x => x && (x.id != null || (x.rec && x.rec.id != null))).slice(0, 200);
        const refunds = [], events = [], denied = [], charges = [];
        // 관리자만 할 수 있는 변경(사무소 등록·삭제, 코인 충전, 권한 열고 닫기, 가입 승인, 구매 확인·환불, 알림 스위치)은 관리자 비밀번호가 함께 올 때만 반영한다
        const v = guard.viewer(sess, base.partners, base.misc);
        const isAdmin = (!!process.env.ADMIN_PASSWORD && String(body.pw || '') === process.env.ADMIN_PASSWORD) || v.adm || sess.open === true;
        if (isAdmin) v.adm = true;
        const newCodes = new Set();
        const ctx = { v, isAdmin, partners: base.partners, leads: base.leads, denied, extraHold: {}, sent: {}, newLeads: 0 };
        if (inL.length) {
            const cur = await hget(store, K.L, inL.map(x => x.id));
            // 새 요청은 한 브라우저에서 1시간 10건, 전체 1시간 150건까지 (알림 문자가 사무소 전체로 나가기 때문)
            let newOk = true;
            if (!isAdmin && inL.some(l => !cur[String(l.id)] && !l._del)) newOk = !(await guard.limit(store, 'kon:nl:' + v.sid, 10, 3600)) && !(await guard.limit(store, 'kon:nlg', 150, 3600));
            const args = ['HSET', K.L];
            inL.forEach(l => {
                const st0 = cur[String(l.id)];
                if (!st0 && !isAdmin && !newOk) { denied.push('요청 접수(잠시 뒤 다시)'); return; }
                const g = guard.guardLead(st0, l, ctx); if (!g) return;
                mergeLead.charges = charges; let m; try { m = mergeLead(st0, g, refunds, events); } finally { mergeLead.charges = null; }
                let s = JSON.stringify(m);
                if (s.length > 700000) { m.photos = []; m.photosCut = true; s = JSON.stringify(m); }
                args.push(String(l.id), s);
            });
            if (args.length > 2) await store.call(args);
        }
        // 사무소: 보낸 것 + 반환 대상
        const pOps = {};
        inP.forEach(x => { const rec = x.rec || null, id = String(rec ? rec.id : x.id); const d = Object.assign({}, x.d || {});
            if (!isAdmin) { const g = guard.guardPartner(base.partners.find(p => p && String(p.id) === id), { rec, d, ch: Array.isArray(x.ch) ? x.ch : null }, ctx); if (g) pOps[id] = g; return; }
            if (!isAdmin && +d.credit > 0) { d.credit = 0; denied.push('코인 충전'); } if (!isAdmin) { if (+d.credit < 0) d.credit = 0; if (d.chosen) d.chosen = 0; } /* 차감과 상담 횟수는 아래에서 서버가 직접 계산한다 */ pOps[id] = { rec, d, ch: Array.isArray(x.ch) ? x.ch : null }; });
        const logAdd = {};
        charges.forEach(c => { if (c.pid == null) return; const id = String(c.pid), o = pOps[id] || (pOps[id] = { rec: null, d: {} }); o.d.credit = (+o.d.credit || 0) - c.n; if (c.chosen) o.d.chosen = (+o.d.chosen || 0) + 1; (logAdd[id] = logAdd[id] || []).push(c); });
        refunds.forEach(r => { const o = pOps[r.pid] || (pOps[r.pid] = { rec: null, d: {} }); o.d.credit = (+o.d.credit || 0) + r.n; o.d.sent = (+o.d.sent || 0) - 1; });
        // 제안 수는 서버가 받아들인 제안만 센다
        Object.keys(ctx.sent).forEach(id => { const o = pOps[id] || (pOps[id] = { rec: null, d: {} }); o.d.sent = (+o.d.sent || 0) + ctx.sent[id]; });
        const pids = Object.keys(pOps);
        if (pids.length) {
            const cur = await hget(store, K.P, pids);
            const args = ['HSET', K.P];
            pids.forEach(id => {
                const st = cur[id], op = pOps[id];
                if (!st && !op.rec) return;
                if (!isAdmin) {
                    if (!st) { denied.push('사무소 등록'); return; }
                    if (op.rec && op.rec._del) { denied.push('사무소 삭제'); op.rec = null; }
                    if (op.rec && !op.ch) { ['on', 'code', 'own'].forEach(k => { if (st[k] !== undefined && op.rec[k] !== st[k]) { op.rec[k] = st[k]; denied.push('사무소 권한·코드'); } }); if (op.rec.credit !== undefined && typeof op.rec.credit !== typeof st.credit) { op.rec.credit = st.credit; denied.push('코인 방식'); } }
                }
                if (st && op.d && +op.d.chosen && typeof st.chosen !== 'number') st.chosen = 0;
                const mp = mergePartner(st, op.rec, op.d, op.ch);
                // 사무소 로그인 코드는 처음 정해진 뒤로 누구도(관리자 화면도) 바꾸지 못한다. 코드 없이 들어온 새 사무소는 서버가 겹치지 않게 정한다
                if (mp && !mp._del) {
                    if (st && st.code) mp.code = st.code;
                    else { const used = new Set(); base.partners.forEach(p => { if (!p || String(p.id) === String(id)) return; used.add(guard.normCode(p.code)); (Array.isArray(p.staff) ? p.staff : []).forEach(x => { if (x) used.add(guard.normCode(x.c)); }); }); newCodes.forEach(c => used.add(c));
                        let c = guard.normCode(mp.code); if (!/^[A-Z0-9]{5,8}$/.test(c) || used.has(c)) { do { c = String(crypto.randomInt(10000, 100000)); } while (used.has(c)); } mp.code = c; newCodes.add(c); }
                }
                if (logAdd[id] && typeof (st && st.credit) === 'number') { let bal = mp.credit + logAdd[id].reduce((a, c) => a + c.n, 0); const at = kst(Date.now()); logAdd[id].forEach(c => { bal -= c.n; mp.coinLog = (mp.coinLog || []).concat([{ at, d: -c.n, why: (c.why + ' · ' + ((c.lead.brief && c.lead.brief.tname) || '요청') + ' · ' + String(c.lead.region || '').slice(0, 16)), by: '자동', bal, k: c.k }]).slice(-200); }); }
                else if (logAdd[id] && st && typeof st.credit !== 'number') { /* 무제한 사무소는 차감하지 않는다 */ }
                args.push(id, JSON.stringify(mp));
            });
            if (args.length > 2) await store.call(args);
        }
        const always = [];
        if (body.misc && typeof body.misc === 'object') {
            const prevM = parse(await store.call(['GET', K.M])) || {};
            if (!isAdmin) {
                body.misc = guard.guardMisc(body.misc, prevM, ctx) || {};
                if (body.misc.apps && (await guard.limit(store, 'kon:na:' + v.sid, 3, 86400))) { delete body.misc.apps; denied.push('가입 신청(오늘은 더 보낼 수 없어요)'); }
            }
            const up = (body.misc.apps && Array.isArray(body.misc.apps.up)) ? body.misc.apps.up : [];
            up.forEach(a => { if (!a || a.id == null) return; const old = (prevM.apps || []).find(x => String(x.id) === String(a.id)); if ((a.status === '승인' || a.status === '반려') && (!old || old.status !== a.status)) always.push({ t: 'app', app: a }); });
            const bu = (body.misc.buys && Array.isArray(body.misc.buys.up)) ? body.misc.buys.up : [];
            bu.forEach(x => { if (x && x.id != null && x.st === '대기' && !(prevM.buys || []).some(y => String(y.id) === String(x.id))) always.push({ t: 'buy', buy: x }); });
            up.forEach(a => { if (a && a.id != null && a.status === '신규' && !(prevM.apps || []).some(y => String(y.id) === String(a.id))) always.push({ t: 'appnew', app: a }); });
            const m = mergeMisc(prevM, body.misc);
            await store.call(['SET', K.M, JSON.stringify(m)]);
        }
        await store.call(['INCR', K.V]);
        const all = await readAll(store);
        const out = { all, denied: [...new Set(denied)], sess, pw: isAdmin };
        const on = !(all.misc && all.misc.notify && all.misc.notify.on === false); // 문자 알림 스위치 (기본값: 켜짐)
        const kkSw = !!(all.misc && all.misc.notify && all.misc.notify.kk === true), any = on || kkSw; // 카카오 알림톡 스위치는 문자와 따로 켜고 끈다
        const evs = always.concat(any ? events : []);
        if (events.length && !any) await smsLog(store, { t: '건너뜀', why: '카톡·문자 알림이 모두 꺼져 있음', n: events.length });
        if (evs.length && origin) {
            try {
                const hour = 'kon:sms:' + new Date().toISOString().slice(0, 13);
                const n = +(await store.call(['INCR', hour])) || 0;
                if (n === 1) await store.call(['EXPIRE', hour, '7200']);
                /* 가입 승인 코드처럼 꼭 가야 하는 안내(always)는 문자 스위치와 상관없이 보낸다. 나머지(opt)는 문자가 꺼져 있으면 알림톡으로만 보낸다 */
                const la = buildSms(always, all.partners, origin), le = any ? buildSms(events, all.partners, origin) : []; le.forEach(m => { m.opt = true; });
                const list = la.concat(le);
                if (!list.length) await smsLog(store, { t: '건너뜀', why: '받을 번호 없음 (' + evs.map(e => e.t === 'lead' ? '새 요청: 번호 등록된 사무소 없음' : e.t === 'prop' ? '제안 도착: 고객 번호 형식 오류' : e.t === 'chosen' ? '상담 신청: 사무소 번호 없음' : e.t === 'opened' ? '제안 열람: 사무소 번호 없음' : (e.t === 'buy' || e.t === 'appnew') ? '관리자 알림: ADMIN_PHONES 미설정' : '가입 결과: 신청자 번호 오류').join(', ') + ')' });
                else if (n > 400) await smsLog(store, { t: '건너뜀', why: '시간당 발송 한도 초과' });
                else { sendAll.noSms = !on; sendAll.noKk = !(all.misc && all.misc.notify && all.misc.notify.kk === true); /* 알림톡은 관리자가 켰을 때만. 기본은 문자 */ out.sms = await sendAll(store, list); }
            } catch (e) { console.error('알림 처리 오류:', e && e.message); }
        }
        return out;
    });
}
// 저장 결과를 보낸 사람이 볼 수 있는 범위로 걸러서 돌려준다
function pushView(out) {
    const v = guard.viewer(out.sess, out.all.partners, out.all.misc); if (out.pw) v.adm = true;
    const r = guard.viewAll(out.all, v);
    if (out.denied.length) r.denied = out.denied;
    if (out.sms !== undefined) r.sms = out.sms;
    return r;
}

/* ---------- 48시간 미열람 코인 자동 반환 ---------- */
const RET_MS = 48 * 3600 * 1000;
function kst(t) { const d = new Date(t + 9 * 3600 * 1000), z = n => String(n).padStart(2, '0'); return (d.getUTCMonth() + 1) + '.' + z(d.getUTCDate()) + ' ' + z(d.getUTCHours()) + ':' + z(d.getUTCMinutes()); }

async function sweep(store, now) {
    // 5분에 한 번만 검사
    if ((await store.call(['SET', 'kon:sweep', '1', 'NX', 'EX', '300'])) !== 'OK') return 0;
    return withLock(store, async () => {
        const st = await readAll(store);
        const back = {}, changed = [];
        st.leads.forEach(l => {
            if (l._del || !Array.isArray(l.props)) return;
            let hit = false;
            l.props.forEach(p => {
                if (!p || !p.ts || p.ret || p.opened || p.chosen || p.pay === 'open' || now - p.ts < RET_MS) return; // 열람 시 차감 방식의 제안은 반환할 코인이 없음
                const amt = Math.max(0, +p.charged || 0);
                p.ret = '48시간 미열람'; p.retAt = kst(now); p.retBy = '자동'; p.refunded = amt;
                if (amt > 0 && p.partnerId) back[p.partnerId] = (back[p.partnerId] || 0) + amt;
                hit = true;
            });
            if (hit) { l.log = (Array.isArray(l.log) ? l.log : []).concat([[kst(now), '48시간 미열람 제안 코인 자동 반환']]); changed.push(l); }
        });
        if (!changed.length) return 0;
        const la = ['HSET', K.L]; changed.forEach(l => la.push(String(l.id), JSON.stringify(l))); await store.call(la);
        const pids = Object.keys(back);
        if (pids.length) {
            const pa = ['HSET', K.P];
            st.partners.forEach(p => { if (p && !p._del && back[p.id] && typeof p.credit === 'number') { p.credit += back[p.id]; p.coinLog = [{ at: kst(now), d: back[p.id], why: '48시간 미열람 자동 반환', by: '자동', bal: p.credit }].concat(Array.isArray(p.coinLog) ? p.coinLog : []).slice(0, 200); pa.push(String(p.id), JSON.stringify(p)); } });
            if (pa.length > 2) await store.call(pa);
        }
        await store.call(['INCR', K.V]);
        return changed.length;
    });
}

async function handler(req, res, storeOverride) {
    res.setHeader('Cache-Control', 'no-store');
    const url = process.env.KV_REST_API_URL, token = process.env.KV_REST_API_TOKEN;
    const store = storeOverride || (url && token ? makeStore(url, token) : null);
    if (!store) return res.status(503).json({ ok: false, error: '공용 저장소 환경변수 미설정 (KV_REST_API_URL / KV_REST_API_TOKEN)' });
    try {
        const old = () => res.status(426).json({ ok: false, reload: true, error: '새 버전이 나왔어요 · 화면을 새로고침해 주세요' });
        if (req.method === 'GET') {
            const q = req.query || {};
            if (!(+q.c >= CLIENT_MIN)) return old();
            const ss = await guard.open(store, req, res);
            try { await sweep(store, Date.now()); } catch (e) { console.error('자동 반환 검사 오류:', e && e.message); }
            const cv = q.v;
            // 바뀐 것이 없고 보는 사람도 그대로면 자료를 다시 내려주지 않는다
            const wk = guard.admOk(ss, q.k) ? 'wa' : 'w'; // 관리자 탭과 일반 탭은 보는 범위가 달라서 따로 기억한다
            if (cv != null && cv !== '') { const v = +(await store.call(['GET', K.V])) || 0; if (String(v) === String(cv) && ss.wv === v && ss[wk] && ss[wk] === String(q.w || '')) return res.status(200).json({ ok: true, same: true, v }); }
            const all = await readAll(store), vw = guard.viewer(guard.asTab(ss, q.k), all.partners, all.misc);
            if (ss[wk] !== vw.w || ss.wv !== all.v) { if (ss.wv !== all.v) { ss.w = ''; ss.wa = ''; } ss[wk] = vw.w; ss.wv = all.v; await guard.save(store, ss); }
            return res.status(200).json(Object.assign({ ok: true }, guard.viewAll(all, vw)));
        }
        if (req.method === 'POST') {
            let body = req.body; if (typeof body === 'string') body = parse(body);
            if (!body || typeof body !== 'object') return res.status(400).json({ ok: false, error: '잘못된 요청 형식' });
            // 다른 사이트의 화면이 이 주소로 요청을 보내지 못하게 한다
            { const o = String((req.headers && req.headers.origin) || ''), h = String((req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || ''); if (o && h && o.replace(/^https?:\/\//, '') !== h) return res.status(403).json({ ok: false, error: '허용되지 않은 요청입니다.' }); }
            const ss = await guard.open(store, req, res);
            const bind = async () => { ss.wv = null; await guard.save(store, ss); };
            if (body.a === 'push') {
                if (!(+body.c >= CLIENT_MIN)) return old();
                const pwOk = !!process.env.ADMIN_PASSWORD && String(body.pw || '') === process.env.ADMIN_PASSWORD;
                if (pwOk && !(ss.adm && ss.ak)) { guard.admLogin(ss); await bind(); }
                const k = pwOk ? ss.ak : body.k, wk = guard.admOk(ss, k) ? 'wa' : 'w';
                const host = req.headers && (req.headers['x-forwarded-host'] || req.headers.host);
                const out = await push(store, body, host ? 'https://' + host : '', guard.asTab(ss, k)), r = pushView(out);
                if (ss[wk] !== r.me.w || ss.wv !== out.all.v) { if (ss.wv !== out.all.v) { ss.w = ''; ss.wa = ''; } ss[wk] = r.me.w; ss.wv = out.all.v; await guard.save(store, ss); }
                if (pwOk) r.ak = ss.ak;
                return res.status(200).json(Object.assign({ ok: true }, r));
            }
            if (body.a === 'me') { const all = await readAll(store); return res.status(200).json({ ok: true, me: guard.meOf(guard.viewer(guard.asTab(ss, body.k), all.partners, all.misc)) }); }
            // 사무소 로그인: 코드는 서버만 알고 있고, 맞으면 이 브라우저를 그 사무소로 적어 둔다
            if (body.a === 'plogin') {
                if ((await guard.limit(store, 'kon:pl:' + ss.sid, 10, 600)) || (await guard.limit(store, 'kon:pli:' + guard.ipOf(req), 40, 600))) return res.status(429).json({ ok: false, error: '시도가 너무 많아요 · 10분 뒤에 다시 해주세요' });
                const hit = guard.findByCode((await readAll(store)).partners, body.code);
                if (!hit) { await new Promise(r => setTimeout(r, 700)); return res.status(200).json({ ok: false, error: '코드가 맞지 않아요 · 다시 확인해주세요' }); }
                if (!hit.pa.on) return res.status(200).json({ ok: false, closed: true, error: '제안 권한이 닫혀 있는 사무소예요 · 건축ON에 문의해주세요' });
                ss.pid = String(hit.pa.id); ss.role = hit.st ? '직원' : '대표'; ss.sc = hit.st ? String(hit.st.c) : ''; await bind();
                return res.status(200).json({ ok: true, pid: ss.pid, role: ss.role, sc: ss.sc, name: hit.st ? String(hit.st.n || '') : '' });
            }
            // 카카오 로그인으로 사무소 들어가기 (카카오 계정은 /api/kakao/callback 에서 서버가 확인해 적어 둔 값만 쓴다)
            if (body.a === 'kklogin') {
                if (!ss.kid) return res.status(200).json({ ok: false, error: '카카오 로그인을 먼저 해주세요' });
                const pa = (await readAll(store)).partners.find(p => p && !p._del && String(p.kid || '') === ss.kid);
                if (!pa) return res.status(200).json({ ok: false, none: true, error: '이 카카오 계정에 연결된 사무소가 없어요' });
                if (!pa.on) return res.status(200).json({ ok: false, closed: true, error: '제안 권한이 닫혀 있는 사무소예요 · 건축ON에 문의해주세요' });
                ss.pid = String(pa.id); ss.role = '대표'; ss.sc = ''; await bind();
                return res.status(200).json({ ok: true, pid: ss.pid, role: '대표', sc: '', name: '' });
            }
            // 로그인한 사무소에 카카오 계정 연결
            if (body.a === 'kklink') {
                if (!ss.kid) return res.status(200).json({ ok: false, error: '카카오 로그인을 먼저 해주세요' });
                const r = await withLock(store, async () => {
                    const all = await readAll(store), vw = guard.viewer(ss, all.partners, all.misc);
                    if (!vw.pid || vw.role === '직원') return { ok: false, login: true, error: '먼저 코드로 로그인해 주세요' };
                    if (all.partners.some(p => p && !p._del && String(p.kid || '') === ss.kid && String(p.id) !== vw.pid)) return { ok: false, used: true, error: '이미 다른 사무소에 연결된 카카오 계정이에요' };
                    const me = all.partners.find(p => String(p.id) === vw.pid); me.kid = ss.kid; me.kname = ss.kn || ''; me._u = Date.now();
                    await store.call(['HSET', K.P, String(me.id), JSON.stringify(me)]); await store.call(['INCR', K.V]);
                    return { ok: true };
                });
                return res.status(200).json(r);
            }
            if (body.a === 'logout') {
                const w = String(body.what || '');
                if (w === 'p' || w === 'all') { ss.pid = ''; ss.role = '대표'; ss.sc = ''; }
                if (w === 'a' || w === 'all') { ss.adm = 0; ss.ak = ''; }
                if (w === 'c' || w === 'all') { ss.ph = []; ss.kid = ''; ss.kn = ''; }
                await bind(); return res.status(200).json({ ok: true });
            }
            if (body.a === 'otp') {
                const to = mobile(body.phone);
                if (!to) return res.status(400).json({ ok: false, error: '휴대폰 번호를 정확히 입력해 주세요.' });
                const miss = ['NCP_ACCESS_KEY', 'NCP_SECRET_KEY', 'NCP_SERVICE_ID', 'NCP_SENDER'].filter(k => !process.env[k]);
                if (miss.length && !module.exports._sms) return res.status(200).json({ ok: false, error: '문자 발송이 설정되지 않았어요.' });
                if ((await guard.limit(store, 'kon:otps:' + ss.sid, 10, 3600)) || (await guard.limit(store, 'kon:otpi:' + guard.ipOf(req), 30, 3600)) || (await guard.limit(store, 'kon:otpg', 300, 3600))) return res.status(429).json({ ok: false, error: '인증번호 요청이 많아요. 잠시 뒤 다시 시도해 주세요.' });
                const rk = 'kon:otpn:' + to, n = +(await store.call(['INCR', rk])) || 0;
                if (n === 1) await store.call(['EXPIRE', rk, '600']);
                if (n > 5) return res.status(429).json({ ok: false, error: '인증번호 요청이 많아요. 10분 뒤 다시 시도해 주세요.' });
                const code = String(crypto.randomInt(100000, 1000000));
                await store.call(['SET', 'kon:otp:' + to, JSON.stringify({ c: code, n: 0 }), 'EX', '300']);
                sendSms.last = '';
                const sent = await (module.exports._sms || sendSms)([{ kind: '인증번호', to: [to], text: '[건축ON] 인증번호 ' + code + ' (5분 안에 입력)' }]);
                await smsLog(store, { t: '인증번호', to: maskP(to), ok: !!sent, why: sent ? '' : (sendSms.last || '발송 실패') });
                return res.status(200).json(sent ? { ok: true } : { ok: false, error: '인증번호를 보내지 못했어요. 잠시 후 다시 시도해 주세요.' });
            }
            if (body.a === 'otpv') {
                const to = mobile(body.phone), key = 'kon:otp:' + to, o = parse(await store.call(['GET', key]));
                if (!to || !o) return res.status(200).json({ ok: false, error: '인증번호가 만료됐어요. 다시 받아 주세요.' });
                if (o.n >= 5) { await store.call(['DEL', key]); return res.status(200).json({ ok: false, error: '여러 번 틀렸어요. 인증번호를 다시 받아 주세요.' }); }
                if (String(body.code || '').trim() !== o.c) { o.n++; await store.call(['SET', key, JSON.stringify(o), 'EX', '300']); return res.status(200).json({ ok: false, error: '인증번호가 맞지 않아요.' }); }
                await store.call(['DEL', key]);
                if (!ss.ph.includes(to)) { ss.ph = [to].concat(ss.ph).slice(0, 5); } await bind(); // 인증된 번호를 이 브라우저에 적어 둔다 → 그 번호로 접수한 요청을 볼 수 있다
                return res.status(200).json({ ok: true });
            }
            // 가입 신청 서류(개업필증·자격증) 사진: 신청할 때 한 번만 올릴 수 있고, 관리자만 열어볼 수 있다
            if (body.a === 'appdoc') {
                const id = String(body.id || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 24), k = body.k === 'lic' ? 'lic' : body.k === 'open' ? 'open' : '', img = String(body.img || '');
                const mt = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(img);
                let good = !!(id && k && mt && img.length <= 700000);
                if (good) { // 실제로 열 수 있는 사진인지: base64 가 온전하고, 파일 머리와 꼬리가 형식과 맞아야 한다
                    const buf = Buffer.from(mt[2], 'base64'), t = mt[1];
                    good = buf.length >= 120 && buf.toString('base64').replace(/=+$/, '') === mt[2].replace(/=+$/, '') && (
                        t === 'jpeg' ? (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF && buf.lastIndexOf(Buffer.from([0xFF, 0xD9])) > 100)
                        : t === 'png' ? (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])) && buf.includes(Buffer.from('IHDR')) && buf.includes(Buffer.from('IEND')))
                        : (buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP'));
                }
                if (!good) return res.status(400).json({ ok: false, error: '사진을 올리지 못했어요. 다른 사진으로 다시 해주세요.' });
                const hk = 'kon:appdocn:' + new Date().toISOString().slice(0, 13), hn = +(await store.call(['INCR', hk])) || 0; if (hn === 1) await store.call(['EXPIRE', hk, '7200']);
                if (hn > 120) return res.status(429).json({ ok: false, error: '잠시 뒤 다시 해주세요.' });
                const r = await store.call(['SET', 'kon:appdoc:' + id + ':' + k, img, 'NX', 'EX', String(365 * 86400)]);
                return res.status(200).json(r === 'OK' ? { ok: true } : { ok: false, error: '이미 올린 서류예요.' });
            }
            if (body.a === 'appdocGet') {
                const pw = process.env.ADMIN_PASSWORD;
                if (!pw || String(body.password || '') !== pw) { await new Promise(r => setTimeout(r, 800)); return res.status(401).json({ ok: false, error: '관리자만 볼 수 있어요.' }); }
                const id = String(body.id || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 24), k = body.k === 'lic' ? 'lic' : 'open';
                const img = await store.call(['GET', 'kon:appdoc:' + id + ':' + k]);
                return res.status(200).json(img ? { ok: true, img } : { ok: false, error: '첨부된 서류가 없어요.' });
            }
            if (body.a === 'admin' || body.a === 'reset' || body.a === 'smstest' || body.a === 'smslog') {
                if (await guard.limit(store, 'kon:adi:' + guard.ipOf(req), 60, 600)) return res.status(429).json({ ok: false, error: '시도가 너무 많아요 · 10분 뒤에 다시 해주세요' });
                const pw = process.env.ADMIN_PASSWORD;
                if (!pw) return res.status(500).json({ ok: false, error: 'ADMIN_PASSWORD 미설정' });
                if (String(body.password || '') !== pw) { await new Promise(r => setTimeout(r, 800)); return res.status(401).json({ ok: false, error: '비밀번호가 올바르지 않습니다.' }); }
                if (body.a === 'admin') { guard.admLogin(ss); await bind(); return res.status(200).json({ ok: true, ak: ss.ak }); }
                if (body.a === 'smslog') { const L = await store.call(['LRANGE', 'kon:smslog', '0', '29']); const log = (Array.isArray(L) ? L : []).map(parse).filter(Boolean); await Promise.all(log.filter(x => x.rid).slice(0, 8).map(async x => { x.res = await kkResult(x.rid); })); return res.status(200).json({ ok: true, log, kakao: await kkStatus(store) }); }
                if (body.a === 'smstest') {
                    const to = mobile(body.phone);
                    if (!to) return res.status(400).json({ ok: false, error: '휴대폰 번호를 정확히 입력해 주세요.' });
                    const miss = ['NCP_ACCESS_KEY', 'NCP_SECRET_KEY', 'NCP_SERVICE_ID', 'NCP_SENDER'].filter(k => !process.env[k]);
                    if (miss.length) return res.status(200).json({ ok: false, error: '문자 설정이 빠져 있어요: ' + miss.join(', ') });
                    sendSms.last = '';
                    const n = await sendSms([{ to: [to], text: '[건축ON] 문자 알림 시험 발송입니다. 이 문자가 보이면 알림이 정상 동작합니다.' }]);
                    return res.status(200).json(n ? { ok: true } : { ok: false, error: '발송 실패: ' + (sendSms.last || '원인 미상') });
                }
                if (body.a === 'reset') { await store.call(['DEL', K.L, K.P, K.M]); await store.call(['INCR', K.V]); }
                return res.status(200).json({ ok: true });
            }
            return res.status(400).json({ ok: false, error: '알 수 없는 요청' });
        }
        return res.status(405).json({ ok: false, error: '허용되지 않는 메서드' });
    } catch (e) {
        if (e && e.busy) return res.status(503).json({ ok: false, busy: true, error: '저장이 붐벼요 · 잠시 뒤 자동으로 다시 시도해요' });
        console.error('공용 저장소 오류:', e && e.message);
        return res.status(500).json({ ok: false, error: '공용 저장소 오류: ' + (e && e.message) });
    }
}

module.exports = handler;
module.exports._kk = { kkFill, sendKakao, sendAll, kkOn, kkStatus };
module.exports._lib = { makeStore, withLock, hget, parse, kst, K, mergeMisc, sendSms, mobile };
module.exports._test = { sweep, mergeLead, mergePartner, mergeMisc, push, pushView, readAll, buildSms };
module.exports._guard = guard;
