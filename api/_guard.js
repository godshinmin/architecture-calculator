// 건축ON 서버 보호 (v138)
//
// 1) 로그인 확인: 브라우저마다 서버가 발급한 쿠키(kon_s)로 구분하고, 그 브라우저가 무엇으로 확인됐는지
//    (사무소 코드 · 휴대폰 인증 · 카카오 로그인 · 관리자 비밀번호)를 서버 저장소에 적어 둔다.
// 2) 내려주는 자료 거르기: 보는 사람에 따라 볼 수 있는 것만 내려준다.
//      - 로그인 안 한 사람: 사무소 소개만
//      - 고객: 본인 요청과 받은 제안
//      - 사무소: 요청 내용(연락처 제외), 본인 제안, 상담이 연결된 고객의 연락처
//      - 관리자: 전체
//    사무소 로그인 코드·직원 코드·코인·전화번호는 본인(과 관리자)에게만 내려간다.
// 3) 올라오는 변경 거르기: 본인 것만 바꿀 수 있다.

const crypto = require('crypto');

const COOKIE = 'kon_s', DAYS = 180, ADM_MS = 12 * 3600 * 1000;
const COIN_CAT = { permit: 1, new: 3, int: 2 };
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const mobile = (p) => { const d = String(p || '').replace(/\D/g, ''); return /^01[016789]\d{7,8}$/.test(d) ? d : ''; };
const parse = (s) => { try { return JSON.parse(s); } catch (e) { return null; } };
const str = (v, n) => String(v == null ? '' : v).slice(0, n);
const normCode = (c) => String(c || '').toUpperCase().replace(/[\s-]/g, '');

function cookieOf(req, name) {
    const m = String((req.headers && req.headers.cookie) || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]*)'));
    return m ? m[1] : '';
}
function addCookie(res, line) {
    if (!res || !res.setHeader) return;
    let cur = res.getHeader ? res.getHeader('Set-Cookie') : null;
    cur = cur ? (Array.isArray(cur) ? cur.slice() : [String(cur)]) : [];
    cur.push(line); res.setHeader('Set-Cookie', cur);
}

/* ---------- 브라우저 구분(세션) ---------- */
async function open(store, req, res) {
    let c = cookieOf(req, COOKIE);
    if (!/^[0-9a-f]{48}$/.test(c)) {
        c = crypto.randomBytes(24).toString('hex');
        addCookie(res, COOKIE + '=' + c + '; Path=/; Max-Age=' + DAYS * 86400 + '; HttpOnly; Secure; SameSite=Lax');
    }
    const sid = sha('kon-s:' + c).slice(0, 32);
    const rec = parse(await store.call(['GET', 'kon:s:' + sid])) || {};
    const s = { sid, ph: Array.isArray(rec.ph) ? rec.ph.map(mobile).filter(Boolean).slice(0, 5) : [], kid: str(rec.kid, 30), pid: str(rec.pid, 40), role: rec.role === '직원' ? '직원' : '대표', sc: str(rec.sc, 12), adm: +rec.adm || 0, kn: str(rec.kn, 20), w: str(rec.w, 12), wa: str(rec.wa, 12), ak: str(rec.ak, 40), wv: rec.wv == null ? null : +rec.wv };
    if (s.adm && Date.now() - s.adm > ADM_MS) { s.adm = 0; s.ak = ''; }
    return s;
}
async function save(store, s) {
    const rec = { ph: s.ph, kid: s.kid, pid: s.pid, role: s.role, sc: s.sc, adm: s.adm || 0, kn: s.kn || '', w: s.w || '', wa: s.wa || '', ak: s.adm ? (s.ak || '') : '', wv: s.wv == null ? null : s.wv };
    await store.call(['SET', 'kon:s:' + s.sid, JSON.stringify(rec), 'EX', String(DAYS * 86400)]);
}
// 한도: 정해진 시간 안에 n번까지
async function limit(store, key, max, sec) {
    const n = +(await store.call(['INCR', key])) || 0;
    if (n === 1) await store.call(['EXPIRE', key, String(sec)]);
    return n > max;
}
function admLogin(s) { s.adm = Date.now(); if (!s.ak) s.ak = crypto.randomBytes(16).toString('hex'); return s.ak; }
const admOk = (s, k) => !!s.adm && !!s.ak && String(k || '') === s.ak;
// 이 요청을 보낸 탭이 관리자 표를 내지 않았으면 관리자가 아닌 것으로 본다
const asTab = (s, k) => Object.assign({}, s, { adm: admOk(s, k) ? s.adm : 0 });
function ipOf(req) { return String((req.headers && req.headers['x-forwarded-for']) || 'unknown').split(',')[0].trim().slice(0, 60); }

/* ---------- 보는 사람 확정 ---------- */
const staffOf = (pa, c) => { c = normCode(c); return (pa && Array.isArray(pa.staff) && pa.staff.find(x => x && String(x.c) === c)) || null; };
function findByCode(partners, code) {
    const c = normCode(code); if (c.length < 5) return null;
    for (const p of partners) { if (!p || p._del) continue; if (normCode(p.code) === c) return { pa: p, st: null }; const st = staffOf(p, c); if (st) return { pa: p, st }; }
    return null;
}
// 세션에 적힌 사무소가 지금도 유효한지(삭제·권한 닫힘·직원 코드 해제) 확인해서 보는 사람을 정한다
function viewer(s, partners, misc) {
    const v = { sid: s.sid, ph: s.ph.slice(), kid: s.kid, pid: '', role: '', sc: '', adm: !!s.adm, apps: [] };
    if (s.pid) {
        const pa = partners.find(p => p && !p._del && String(p.id) === s.pid);
        if (pa && pa.on && (s.role !== '직원' || staffOf(pa, s.sc))) { v.pid = s.pid; v.role = s.role; v.sc = s.role === '직원' ? s.sc : ''; }
    }
    ((misc && misc.apps) || []).forEach(a => { if (a && a.pid && a.status === '승인' && ownsApp(a, v)) v.apps.push(String(a.pid)); });
    v.w = sha([v.pid, v.role, v.sc, v.adm ? 1 : 0, v.kid, v.ph.join(','), v.apps.join(',')].join('|')).slice(0, 10);
    return v;
}
const ownsApp = (a, v) => !!a && ((a._o && a._o === v.sid) || (!!v.kid && String(a.kid || '') === v.kid));
const isMine = (l, v) => !!l && ((Array.isArray(l._o) && l._o.includes(v.sid)) || (!!v.kid && String(l.kid || '') === v.kid) || (v.ph.length > 0 && v.ph.includes(mobile(l.phone))));
const meOf = (v) => ({ pid: v.pid, role: v.role, sc: v.sc, adm: v.adm, kid: !!v.kid, ph: v.ph.length, w: v.w });

/* ---------- 내려주는 자료 거르기 ---------- */
const L_HIDE = ['name', 'phone', 'addrFull', 'kid', 'tok', 'idem', 'consent', 'memo', 'contract', 'blocked', '_o'];
const P_HIDE = ['code', 'staff', 'credit', 'coinLog', 'paid', 'phone', 'kid', 'kname', 'smsOff', 'phrases'];

function viewLead(l, v) {
    if (!l || l._del) return null;
    if (v.adm) { const o = Object.assign({}, l); delete o._o; return o; }
    if (isMine(l, v)) { const o = Object.assign({}, l); delete o._o; delete o.memo; delete o.contract; delete o.blocked; o.log = []; return o; }
    if (v.pid) {
        const o = Object.assign({}, l); L_HIDE.forEach(k => { delete o[k]; }); o.log = []; o.name = ''; o.phone = '';
        let open = false;
        o.props = (Array.isArray(l.props) ? l.props : []).map(p => {
            if (!p) return p;
            if (String(p.partnerId) === v.pid) { if (p.chosen) open = true; return p; }
            return { id: p.id, partnerId: p.partnerId, at: p.at, ts: p.ts, ret: p.ret ? '반환' : null, canceled: p.canceled ? { at: '' } : undefined, hid: 1 };
        });
        if (open) { o.name = l.name; o.phone = l.phone; o.addrFull = l.addrFull || ''; }
        return o;
    }
    return null;
}
function viewPartner(p, v, chosenPids) {
    if (!p || p._del) return null;
    if (v.adm) return p;
    const id = String(p.id);
    if (v.pid === id) {
        if (v.role !== '직원') return p;
        const o = Object.assign({}, p); delete o.code; o.staff = (Array.isArray(p.staff) ? p.staff : []).filter(x => x && String(x.c) === normCode(v.sc)); return o;
    }
    const o = Object.assign({}, p); P_HIDE.forEach(k => { delete o[k]; });
    if (typeof p.credit === 'number') o.credit = 0; // 다른 사무소의 잔액은 내려주지 않는다 (숫자형이라는 것만 유지)
    if (v.apps.includes(id)) o.code = p.code;       // 가입 신청자 본인: 승인된 내 사무소 코드
    if (chosenPids.has(id)) o.phone = p.phone;      // 내가 상담을 신청한 사무소의 전화번호
    return o;
}
function viewAll(all, v) {
    const leads = [], chosen = new Set(), grants = new Set(), mineIds = [];
    all.leads.forEach(l => {
        const o = viewLead(l, v); if (!o) return; leads.push(o);
        const mine = isMine(l, v); if (mine) mineIds.push(l.id);
        (Array.isArray(l.props) ? l.props : []).forEach(p => {
            if (!p || !p.chosen) return;
            if (mine) chosen.add(String(p.partnerId));
            if (v.adm || mine || String(p.partnerId) === v.pid) grants.add(String(l.id) + ':' + p.partnerId);
        });
    });
    const vis = new Set(leads.map(l => String(l.id)));
    ((all.misc && all.misc.grants) || []).forEach(g => { g = String(g); const i = g.indexOf(':'), lid = g.slice(0, i), pid = g.slice(i + 1); if (vis.has(lid) && (v.adm || pid === v.pid || mineIds.some(x => String(x) === lid))) grants.add(g); });
    const partners = all.partners.map(p => viewPartner(p, v, chosen)).filter(Boolean);
    const m = all.misc || {}, strip = (a) => { const o = Object.assign({}, a); delete o._o; return o; };
    const misc = {
        apps: (m.apps || []).filter(a => v.adm || ownsApp(a, v)).map(strip),
        adminReq: v.adm ? (m.adminReq || []) : [],
        admins: v.adm ? (m.admins || []) : [],
        buys: (m.buys || []).filter(b => v.adm || (v.pid && b && String(b.pid) === v.pid)),
        grants: [...grants],
        members: m.members || {},
    };
    if (m.notify) misc.notify = m.notify;
    return { leads, partners, misc, v: all.v, me: meOf(v), mine: mineIds };
}

/* ---------- 올라오는 변경 거르기 ---------- */
const L_LOCK = ['id', 'name', 'phone', 'addrFull', 'kid', 'tok', 'idem', 'consent', 'memo', 'contract', 'blocked', '_o', 'ts', 'at', 'cap', 'demo'];
const CUST_STAGE = ['미처리', '제안중', '상담중', '종료'];
function logLines(inc, st) {
    const seen = new Set(((st && st.log) || []).map(x => JSON.stringify(x)));
    return (Array.isArray(inc && inc.log) ? inc.log : []).filter(x => Array.isArray(x) && x.length === 2).map(x => [str(x[0], 20), str(x[1], 240)]).filter(x => !seen.has(JSON.stringify(x))).slice(0, 12);
}
const leadOpen = (l) => !!l && !l._del && !l.closed && !l.ended && !l.cdel && l.want !== false && !['계약', '종료'].includes(l.stage);
function holdOf(pid, leads) {
    let h = 0;
    leads.forEach(l => { if (!l || l._del || l.ended || l.cdel) return; (l.props || []).forEach(p => { if (!p || String(p.partnerId) !== pid || p.ret || p.canceled || p.pay !== 'open') return; const c = COIN_CAT[l.brief && l.brief.cat] || 1; if (!p.opened) h += c; if (!p.chosen) h += c; }); });
    return h;
}
function cleanProp(q, st, pa) {
    const lo = Math.round(+q.lo), hi = Math.round(+q.hi), mid = Math.round(+q.mid);
    if (!(lo > 0 && hi >= lo && hi <= 1e11 && mid >= lo && mid <= hi)) return null;
    const comment = String(q.comment || '').trim(); if (comment.length < 5 || comment.length > 300) return null;
    const coin = COIN_CAT[st.brief && st.brief.cat] || 1;
    const x = (q.x && typeof q.x === 'object') ? { scope: str(q.x.scope, 200), visit: str(q.x.visit, 10), need: str(q.x.need, 120), excl: str(q.x.excl, 120) } : null;
    return {
        id: /^pr[a-z0-9]{4,24}$/.test(String(q.id || '')) ? String(q.id) : 'pr' + Date.now().toString(36) + crypto.randomInt(1296).toString(36),
        partnerId: pa.id, p: str(pa.name, 40), lo, hi, mid, amt: str(q.amt, 24), period: str(q.period, 20), comment, reason: str(q.reason, 80),
        items: (Array.isArray(q.items) ? q.items : []).filter(i => i && +i.amt > 0).slice(0, 20).map(i => ({ n: str(i.n, 30), amt: Math.round(+i.amt), extra: !!i.extra })),
        coin, charged: 0, pay: 'open', x, ver: Number.isFinite(+q.ver) ? +q.ver : 0, at: str(q.at, 20), ts: Date.now(), opened: null, chosen: null, ret: null, demo: !!q.demo
    };
}

// 요청 한 건의 변경을 보낸 사람 권한에 맞게 고쳐서 돌려준다. null 이면 반영하지 않는다.
// ctx: { v, isAdmin, partners(전체), leads(전체), denied[], extraHold{}, newLeads }
function guardLead(st, inc, ctx) {
    const v = ctx.v;
    if (ctx.isAdmin) return inc;
    if (!st) {
        if (inc._del) return null;
        const ph = mobile(inc.phone); if (!ph || String(inc.name || '').trim().length < 1) { ctx.denied.push('요청 접수(연락처 확인)'); return null; }
        if (ctx.leads.some(l => l && !l._del && l.blocked && mobile(l.phone) === ph)) { ctx.denied.push('요청 접수'); return null; }
        if (++ctx.newLeads > 3) { ctx.denied.push('요청 접수(한꺼번에 너무 많음)'); return null; }
        const o = Object.assign({}, inc);
        ['memo', 'contract', 'blocked', 'ended', 'cdel', '_del'].forEach(k => { delete o[k]; });
        o.name = str(String(inc.name).trim(), 30); o.phone = str(inc.phone, 20); o.kid = v.kid || ''; o._o = [v.sid];
        o.props = []; o.stage = '미처리'; o.closed = false; o.ts = Date.now();
        o.log = logLines(inc, null).slice(0, 4);
        return o;
    }
    if (st._del) return null;
    if (inc._del) { ctx.denied.push('요청 삭제'); return null; }
    const sp = Array.isArray(st.props) ? st.props : [], ip = Array.isArray(inc.props) ? inc.props : [];
    let o = null;
    if (isMine(st, v)) {
        o = Object.assign({}, inc);
        L_LOCK.forEach(k => { if (st[k] !== undefined) o[k] = st[k]; else delete o[k]; });
        if (!st.kid && v.kid) o.kid = v.kid;
        if (!CUST_STAGE.includes(o.stage)) o.stage = st.stage;
        if (st.ended) o.ended = st.ended;
        if (st.cdel) o.cdel = st.cdel;
        if (st.closed) o.closed = true;
        delete o._del;
        o.log = logLines(inc, st);
        o.props = sp.map(p => {
            const q = ip.find(x => x && x.id === p.id), r = Object.assign({}, p);
            if (q && q.opened && !p.opened && !p.canceled && !p.ret && !st.ended) r.opened = str(q.opened, 20);
            if (q && q.chosen && !p.chosen && (p.opened || r.opened) && !p.canceled && !st.ended) r.chosen = str(q.chosen, 20);
            return r;
        });
    }
    if (v.pid) {
        const pa = ctx.partners.find(p => p && !p._del && String(p.id) === v.pid);
        if (!o) { o = Object.assign({}, st); o.props = sp.slice(); o.log = []; }
        if (pa && !sp.some(p => p && String(p.partnerId) === v.pid)) {
            const q = ip.find(x => x && String(x.partnerId) === v.pid);
            if (q) {
                const pr = leadOpen(st) && sp.length < 5 ? cleanProp(q, st, pa) : null;
                if (!pr) ctx.denied.push('제안 발송(마감됐거나 내용 확인 필요)');
                else if (typeof pa.credit === 'number' && pa.credit < holdOf(v.pid, ctx.leads) + (ctx.extraHold[v.pid] || 0) + pr.coin * 2) ctx.denied.push('제안 발송(코인 부족)');
                else { o.props = o.props.concat([pr]); o.log = (o.log || []).concat(logLines(inc, st).slice(0, 3)).slice(0, 12); ctx.extraHold[v.pid] = (ctx.extraHold[v.pid] || 0) + pr.coin * 2; ctx.sent[v.pid] = (ctx.sent[v.pid] || 0) + 1; }
            }
        }
    }
    return o;
}

// 사무소 한 곳의 변경. 관리자가 아니면 본인 사무소만, 그 안에서도 코드·권한·코인은 못 바꾼다.
const P_LOCK = ['id', 'ts', 'on', 'code', 'own', 'credit', 'coinLog', 'paid', 'kid', 'kname', 'sent', 'chosen', 'won'];
function guardPartner(st, op, ctx) {
    const v = ctx.v;
    if (ctx.isAdmin) return op;
    if (!st || st._del || v.pid !== String(st.id)) return null;
    const out = { rec: null, d: {}, ch: null };
    if (op.rec && !op.rec._del && Array.isArray(op.ch)) {
        let keys = op.ch.map(String).filter(k => !P_LOCK.includes(k) && k !== '_u');
        // 카카오 연결 해제는 본인이 할 수 있다 (연결은 서버가 카카오 로그인을 확인한 뒤에만)
        if (op.ch.includes('kid') && !op.rec.kid && v.role !== '직원') { keys.push('kid', 'kname'); op.rec.kid = ''; op.rec.kname = ''; }
        if (v.role === '직원') keys = keys.filter(k => k !== 'staff' && k !== 'phone' && k !== 'smsOff');
        if (keys.includes('staff')) op.rec.staff = cleanStaff(op.rec.staff, st, ctx.partners);
        if (keys.length) { out.rec = op.rec; out.ch = keys; }
    }
    return out;
}
function cleanStaff(list, self, partners) {
    const used = new Set();
    partners.forEach(p => { if (!p || p._del) return; used.add(normCode(p.code)); if (String(p.id) !== String(self.id)) (Array.isArray(p.staff) ? p.staff : []).forEach(x => { if (x) used.add(normCode(x.c)); }); });
    const out = [];
    (Array.isArray(list) ? list : []).slice(0, 20).forEach(x => {
        if (!x) return; let c = normCode(x.c);
        if (!/^[A-Z0-9]{5,8}$/.test(c) || used.has(c)) { do { c = String(crypto.randomInt(10000, 100000)); } while (used.has(c)); }
        used.add(c); out.push({ n: str(x.n, 20), c });
    });
    return out;
}

// 그 밖의 목록
function guardMisc(mm, prevM, ctx) {
    const v = ctx.v;
    if (ctx.isAdmin || !mm || typeof mm !== 'object') return mm;
    const out = {};
    if (mm.notify) ctx.denied.push('알림 스위치');
    if (mm.admins) ctx.denied.push('관리자 목록');
    if (mm.apps) {
        const up = (mm.apps.up || []).filter(a => a && a.id != null && a.status === '신규' && !(prevM.apps || []).some(x => String(x.id) === String(a.id))).slice(0, 1)
            .map(a => { const o = Object.assign({}, a); delete o.pid; o._o = v.sid; o.kid = v.kid || ''; if (!v.kid) o.kname = ''; return o; });
        if (up.length) out.apps = { up, del: [] };
    }
    if (mm.buys && v.pid) {
        const up = (mm.buys.up || []).filter(x => x && x.id != null && x.st === '대기' && String(x.pid) === v.pid && !(prevM.buys || []).some(y => String(y.id) === String(x.id))).slice(0, 3);
        if (up.length) out.buys = { up, del: [] };
    }
    if (mm.members && mm.members.set && v.pid && v.role !== '직원' && mm.members.set[v.pid] !== undefined) out.members = { set: { [v.pid]: mm.members.set[v.pid] } };
    return out;
}

module.exports = { admLogin, admOk, asTab, open, save, limit, ipOf, viewer, viewAll, viewLead, viewPartner, meOf, isMine, findByCode, staffOf, guardLead, guardPartner, guardMisc, holdOf, cleanStaff, cookieOf, addCookie, mobile, normCode, COOKIE };
