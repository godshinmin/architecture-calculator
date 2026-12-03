// Vercel Serverless Function - 네이버 클라우드 SENS SMS 발송
// 환경변수 4개 필요:
//   NCP_ACCESS_KEY     - Access Key ID
//   NCP_SECRET_KEY     - Secret Key
//   NCP_SERVICE_ID     - SMS 서비스 ID (ncp:sms:kr:xxxxx:xxxxx)
//   NCP_SENDER         - 등록된 발신번호 (예: 07046473376, 하이픈 없이)

const crypto = require('crypto');

module.exports = async function handler(req, res) {
    // CORS
    // 다른 사이트에서 이 주소로 문자를 보내지 못하게 한다 (같은 사이트의 화면에서만 호출)
    { const o = String(req.headers.origin || ''), h = String(req.headers['x-forwarded-host'] || req.headers.host || ''); if (o && h && o.replace(/^https?:\/\//, '') !== h) return res.status(403).json({ error: '허용되지 않은 요청입니다.' }); }
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') return res.status(200).end();
    if (req.method !== 'POST') return res.status(405).json({error: 'Method not allowed'});
    
    // 환경변수 확인
    const accessKey = process.env.NCP_ACCESS_KEY;
    const secretKey = process.env.NCP_SECRET_KEY;
    const serviceId = process.env.NCP_SERVICE_ID;
    const sender = process.env.NCP_SENDER;
    
    if (!accessKey || !secretKey || !serviceId || !sender) {
        return res.status(500).json({
            success: false,
            error: 'SMS 환경변수 미설정',
            missing: {
                NCP_ACCESS_KEY: !accessKey,
                NCP_SECRET_KEY: !secretKey,
                NCP_SERVICE_ID: !serviceId,
                NCP_SENDER: !sender
            }
        });
    }
    
    // 요청 body 파싱
    let body;
    try {
        body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    } catch(e) {
        return res.status(400).json({error: '잘못된 요청 형식'});
    }
    
    const { phone, message, notifyAdmins } = body || {};
    if (!message || (!phone && !notifyAdmins)) {
        return res.status(400).json({error: 'phone과 message 필수'});
    }

    // 받는 사람: 관리자 알림이면 서버 환경변수 ADMIN_PHONES(쉼표로 구분)만 사용한다. 번호를 코드에 적지 않는다.
    let recipients = [];
    if (notifyAdmins) {
        recipients = String(process.env.ADMIN_PHONES || '').split(',').map(s => s.replace(/[^0-9]/g, '')).filter(s => s.length >= 9 && s.length <= 11).map(to => ({ to }));
        if (!recipients.length) return res.status(200).json({ ok: true, skipped: 'ADMIN_PHONES 미설정' });
    } else {
        // 전화번호 정리 (하이픈·공백 제거)
        const cleanPhone = String(phone).replace(/[^0-9]/g, '');
        if (cleanPhone.length < 9 || cleanPhone.length > 11) {
            return res.status(400).json({error: '올바른 전화번호 형식이 아닙니다.'});
        }
        recipients = [{ to: cleanPhone }];
    }
    if (String(message).length > 1000) return res.status(400).json({error: '메시지가 너무 깁니다.'});
    // 정해진 안내문만 보낸다: 고객용은 계산기 접수 안내, 관리자용은 신규 견적 알림. 그 밖의 내용은 보내지 않는다.
    { const m = String(message);
      const okCust = !notifyAdmins && m.startsWith('[디바이엠건축사사무소]\n건축 인허가 계산기\n') && m.includes('검토 요청이 완료되었습니다') && m.length <= 700 && !/https?:\/\//i.test(m);
      const okAdm = !!notifyAdmins && m.startsWith('[신규 견적 요청]\n');
      if (!okCust && !okAdm) return res.status(400).json({ error: '보낼 수 없는 내용입니다.' }); }
    // 발송 한도: 번호당 1시간 3건, 전체 1시간 60건 (저장소가 없으면 한도 검사 없이 진행)
    try {
        const ku = process.env.KV_REST_API_URL, kt = process.env.KV_REST_API_TOKEN;
        if (ku && kt) {
            const hour = new Date().toISOString().slice(0, 13);
            const kv = async (cmd) => { const r = await fetch(ku, { method: 'POST', headers: { Authorization: 'Bearer ' + kt, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) }); const j = await r.json(); return j && j.result; };
            const g = +(await kv(['INCR', 'calc:sms:' + hour])) || 0; if (g === 1) await kv(['EXPIRE', 'calc:sms:' + hour, '7200']);
            if (g > 60) return res.status(429).json({ error: '잠시 후 다시 시도해 주세요.' });
            if (!notifyAdmins) { const k = 'calc:sms:' + hour + ':' + recipients[0].to; const n = +(await kv(['INCR', k])) || 0; if (n === 1) await kv(['EXPIRE', k, '7200']); if (n > 3) return res.status(429).json({ error: '같은 번호로 너무 많이 요청했습니다.' }); }
        }
    } catch (e) { /* 한도 검사 실패는 발송을 막지 않는다 */ }

    // 서명 생성 (HMAC-SHA256)
    const timestamp = Date.now().toString();
    const method = 'POST';
    const url = `/sms/v2/services/${serviceId}/messages`;
    const signature = makeSignature(secretKey, accessKey, timestamp, method, url);
    
    // 요청 body
    const smsBody = {
        type: 'LMS',                  // SMS(80자 이하) 또는 LMS(장문)
        contentType: 'COMM',
        countryCode: '82',
        from: sender,
        subject: '[디바이엠 견적]',
        content: message,
        messages: recipients
    };
    
    try {
        const response = await fetch(`https://sens.apigw.ntruss.com${url}`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'x-ncp-apigw-timestamp': timestamp,
                'x-ncp-iam-access-key': accessKey,
                'x-ncp-apigw-signature-v2': signature
            },
            body: JSON.stringify(smsBody)
        });
        
        const data = await response.json();
        
        if (response.ok && (data.statusCode === '202' || data.statusCode === 202)) {
            return res.status(200).json({
                success: true,
                requestId: data.requestId,
                requestTime: data.requestTime,
                recipientCount: recipients.length
            });
        }
        return res.status(response.status).json({
            success: false,
            error: data.errorMessage || data.message || 'SMS 발송 실패',
            code: data.statusCode || response.status
        });
    } catch(err) {
        console.error('SMS 발송 오류:', err);
        return res.status(500).json({
            success: false,
            error: err.message
        });
    }
};

// HMAC-SHA256 서명 생성 (네이버 클라우드 SENS 규칙)
function makeSignature(secretKey, accessKey, timestamp, method, url) {
    const space = ' ';
    const newLine = '\n';
    const message = method + space + url + newLine + timestamp + newLine + accessKey;
    const hmac = crypto.createHmac('sha256', secretKey);
    hmac.update(message);
    return hmac.digest('base64');
}
