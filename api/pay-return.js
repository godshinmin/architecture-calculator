/* 코페이가 카드 인증을 마친 뒤 고객 브라우저를 이 주소로 보낸다 (POST, x-www-form-urlencoded).
   여기서 승인 요청과 코인 충전을 끝내고 결과 화면으로 돌려보낸다. */
const pay = require('./pay.js');
const kon = require('./kon.js');
module.exports = async function handler(req, res, storeOverride) {
    res.setHeader('Cache-Control', 'no-store');
    const go = (to) => { res.statusCode = 303; res.setHeader('Location', to); res.end(); };
    if (req.method !== 'POST') return go('/');
    const url = process.env.KV_REST_API_URL, token = process.env.KV_REST_API_TOKEN;
    const store = storeOverride || (url && token ? kon._lib.makeStore(url, token) : null);
    if (!store || !pay._pay.payOn()) return go('/#payfail=' + encodeURIComponent('카드 결제가 연결되지 않았어요'));
    try {
        let form = req.body;
        if (typeof form === 'string') { const q = new URLSearchParams(form); form = {}; q.forEach((v, k) => { form[k] = v; }); }
        const r = await pay._pay.ret(store, form || {});
        return go(r.to);
    } catch (e) { console.error('결제 결과 처리 오류:', e && e.message); return go('/#payfail=' + encodeURIComponent('결제 결과를 처리하지 못했어요 · 문의해 주세요')); }
};
