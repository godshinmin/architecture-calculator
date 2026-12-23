// 검사용 서버: 실제 화면(index.html)과 실제 API 코드를 메모리 저장소에 붙여 띄운다
const http = require('http'), fs = require('fs'), path = require('path');
const R = require('path').join(__dirname, '..') + '/';
process.env.ADMIN_PASSWORD = 'adm-pw-test';
const kon = require(R + 'api/kon.js'), pay = require(R + 'api/pay.js'); const { mem } = require('./mem.js');
const st = mem(); const sms = []; kon._sms = async (list) => { list.forEach(m => sms.push(m)); return list.reduce((a, m) => a + m.to.length, 0); };
const log = [];
const TYPES = { '.html': 'text/html; charset=utf-8', '.webp': 'image/webp', '.js': 'text/javascript', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'); const q = Object.fromEntries(u.searchParams);
  const wrap = () => { res.status = (s) => { res.statusCode = s; return res; }; res.json = (j) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(j)); return res; }; };
  const body = await new Promise(r => { let b = ''; req.on('data', d => b += d); req.on('end', () => r(b)); });
  try {
    if (u.pathname === '/__t/sms') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify(sms)); }
    if (u.pathname === '/__t/log') { res.setHeader('content-type', 'application/json'); const out = log.splice(0); return res.end(JSON.stringify(out)); }
    if (u.pathname === '/__t/kk') { // 검사용: 이 브라우저에 카카오 계정을 서버가 확인한 것으로 적는다
      const g = kon._guard, s = await g.open(st, req, res); s.kid = q.id; s.kn = q.n || ''; s.wv = null; await g.save(st, s); return res.end('ok'); }
    if (u.pathname === '/api/kon') { wrap(); req.query = q; req.body = body ? JSON.parse(body) : null; log.push(req.method + ' ' + (req.body ? req.body.a : 'pull') + (req.body && req.body.a === 'push' ? ' L' + (req.body.leads || []).length + ' P' + (req.body.partners || []).length + ' M' + Object.keys(req.body.misc || {}).join(',') : '')); return await kon(req, res, st); }
    if (u.pathname === '/api/pay') { wrap(); req.query = q; req.body = body ? JSON.parse(body) : null; return await pay(req, res, st); }
    if (u.pathname === '/api/kakao/status') { res.setHeader('content-type', 'application/json'); return res.end('{"on":false}'); }
    if (u.pathname.startsWith('/api/')) { res.statusCode = 404; return res.end('{}'); }
    let f = path.join(R, decodeURIComponent(u.pathname === '/' ? '/index.html' : u.pathname)); if (!f.startsWith(R) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.statusCode = 404; return res.end('nf'); }
    res.setHeader('content-type', TYPES[path.extname(f)] || 'application/octet-stream'); res.setHeader('cache-control', 'no-store'); fs.createReadStream(f).pipe(res);
  } catch (e) { console.error('srv', e); res.statusCode = 500; res.end(String(e)); }
}).listen(+process.env.PORT || 8765, () => console.log('up'));
