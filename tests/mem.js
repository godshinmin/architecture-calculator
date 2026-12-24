// 메모리 저장소 (검사용): 쓰는 Redis 명령만 흉내 낸다
function mem() {
  const kv = new Map(), hs = new Map(), ls = new Map(), exp = new Map();
  const alive = k => { const e = exp.get(k); if (e && e < Date.now()) { kv.delete(k); exp.delete(k); } };
  return { kv, hs, call: async (c) => {
    const [op, k, ...a] = c; alive(k);
    switch (op) {
      case 'GET': return kv.has(k) ? kv.get(k) : null;
      case 'SET': { if (a.includes('NX') && kv.has(k)) return null; kv.set(k, String(a[0])); const i = a.indexOf('EX'), j = a.indexOf('PX'); if (i >= 0) exp.set(k, Date.now() + a[i+1]*1000); else if (j >= 0) exp.set(k, Date.now() + +a[j+1]); else exp.delete(k); return 'OK'; }
      case 'DEL': { [k, ...a].forEach(x => { kv.delete(x); hs.delete(x); ls.delete(x); }); return 1; }
      case 'INCR': { const n = (+kv.get(k) || 0) + 1; kv.set(k, String(n)); return n; }
      case 'EXPIRE': exp.set(k, Date.now() + a[0]*1000); return 1;
      case 'HGETALL': { const h = hs.get(k) || new Map(); const out = []; h.forEach((v, f) => out.push(f, v)); return out; }
      case 'HMGET': { const h = hs.get(k) || new Map(); return a.map(f => h.has(String(f)) ? h.get(String(f)) : null); }
      case 'HSET': { const h = hs.get(k) || new Map(); hs.set(k, h); for (let i = 0; i < a.length; i += 2) h.set(String(a[i]), a[i+1]); return 1; }
      case 'LPUSH': { const l = ls.get(k) || []; ls.set(k, l); l.unshift(a[0]); return l.length; }
      case 'LTRIM': { const l = ls.get(k) || []; ls.set(k, l.slice(+a[0], +a[1] + 1)); return 'OK'; }
      case 'LRANGE': return (ls.get(k) || []).slice(+a[0], +a[1] + 1);
    }
    throw new Error('미지원 명령 ' + op);
  } };
}
// 브라우저 한 대: 쿠키를 기억하고 /api/kon 을 부른다
function browser(handler, store) {
  let cookie = '', ak = '';
  const call = async (method, body, query) => {
    let status = 200, json = null; const hdr = {};
    const req = { method, headers: { cookie, host: 'kon.test', 'x-forwarded-for': '1.1.1.' + (browser.n || 1) }, body, query: query || {} };
    const res = { setHeader: (k, v) => { hdr[k.toLowerCase()] = v; }, getHeader: k => hdr[k.toLowerCase()], status: s => { status = s; return res; }, json: j => { json = j; return res; }, writeHead: (s, h) => { status = s; Object.assign(hdr, h); }, end: () => {} };
    await handler(req, res, store);
    const sc = hdr['set-cookie']; (Array.isArray(sc) ? sc : sc ? [sc] : []).forEach(l => { const m = /^kon_s=([0-9a-f]+)/.exec(l); if (m) cookie = 'kon_s=' + m[1]; });
    if (body && body.a === 'admin' && json && json.ak) ak = json.ak;
    if (body && body.a === 'logout' && (body.what === 'a' || body.what === 'all')) ak = '';
    return { status, j: json };
  };
  return { pull: (q) => call('GET', null, Object.assign({ c: '138' }, ak ? { k: ak } : {}, q || {})), post: (b) => call('POST', b), push: (b) => call('POST', Object.assign({ a: 'push', c: 138 }, b)), raw: call, cookie: () => cookie };
}
module.exports = { mem, browser };
