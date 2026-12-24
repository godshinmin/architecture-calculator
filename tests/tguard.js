const assert = require('assert');
process.env.ADMIN_PASSWORD = 'adm-pw-test';
const R = require('path').join(__dirname, '..') + '/';
const kon = require(R + 'api/kon.js'); const { mem, browser } = require('./mem.js');
let pass = 0; const ok = (c, m) => { assert.ok(c, m); pass++; };
const sent = []; kon._sms = async (list) => { list.forEach(m => sent.push(m)); return list.reduce((a, m) => a + m.to.length, 0); };
(async () => {
  const st = mem(), B = () => browser(kon, st);
  const adm = B(), cust = B(), cust2 = B(), anon = B(), offA = B(), offB = B(), staff = B();
  // 옛 화면(버전 표시 없음)은 새로고침 안내
  ok((await anon.raw('GET', null, {})).status === 426, '옛 화면 차단');
  // 관리자 로그인 + 사무소 2곳 등록
  ok((await adm.post({ a: 'admin', password: 'x' })).status === 401, '관리자 비번 틀림');
  ok((await adm.post({ a: 'admin', password: 'adm-pw-test' })).j.ok, '관리자 로그인');
  const now = Date.now();
  let r = await adm.push({ pw: 'adm-pw-test', partners: [
    { rec: { id: 'pA', ts: now, code: '11111', name: 'A사무소', ceo: '김A', phone: '010-1111-2222', region: '서울', fields: ['전체'], on: true, credit: 10, sent: 0, chosen: 0, won: 0, staff: [{ n: '직원1', c: '33333' }], kid: 'K-A' } },
    { rec: { id: 'pB', ts: now + 1, code: '22222', name: 'B사무소', ceo: '박B', phone: '010-3333-4444', region: '부산', fields: ['전체'], on: true, credit: 1, sent: 0, chosen: 0, won: 0 } } ] });
  ok(r.j.ok && r.j.partners.length === 2 && r.j.partners[0].code === '11111', '관리자는 코드까지 봄');
  ok(r.j.me.adm === true, 'me.adm');

  // 로그인 안 한 사람: 사무소 소개만, 코드·전화·코인 없음, 요청 없음
  r = await anon.pull();
  ok(r.j.ok && r.j.leads.length === 0 && r.j.partners.length === 2, '익명: 사무소 목록만');
  const leak = JSON.stringify(r.j);
  ok(!/11111|22222|33333|010-1111|010-3333|K-A/.test(leak), '익명: 코드·전화·카카오 번호 안 나감');
  ok(r.j.partners[0].credit === 0 && r.j.partners[0].staff === undefined && r.j.partners[0].coinLog === undefined, '익명: 잔액·직원 숨김');

  // 고객이 요청 접수
  const lead = { id: 5001, kid: 'FAKE-KID', name: '홍길동', phone: '010-9999-8888', type: 'usage', region: '서울 송파구', addrFull: '송파구 가락동 1-1 301호', note: '카페로 바꾸려고 해요', brief: { cat: 'permit', tname: '용도변경' }, stage: '계약', memo: '해킹', props: [{ id: 'prx', partnerId: 'pA', lo: 1, hi: 1 }], log: [['12.23 10:00', '요청 접수']], want: true, closed: false, photos: [] };
  r = await cust.push({ leads: [lead] });
  ok(r.j.ok && r.j.leads.length === 1 && r.j.mine.includes(5001), '고객: 내 요청 보임');
  ok(r.j.leads[0].props.length === 0 && r.j.leads[0].stage === '미처리' && r.j.leads[0].memo === undefined && r.j.leads[0].kid === '', '접수 때 제안·단계·메모·카카오번호 위조 무시');
  ok(sent.some(m => m.kind === '새 요청→사무소' && m.to.length === 2), '새 요청 알림 2곳');
  // 다른 고객·익명은 못 봄
  ok((await cust2.pull()).j.leads.length === 0 && (await anon.pull()).j.leads.length === 0, '남의 요청 안 보임');
  // 익명이 남의 요청을 고치거나 지우려 해도 무시
  r = await anon.push({ leads: [{ id: 5001, _del: 1, _u: Date.now() + 9e5 }] });
  r = await anon.push({ leads: [Object.assign({}, lead, { phone: '010-0000-0000', _u: Date.now() + 9e5 })] });
  r = await adm.pull(); ok(r.j.leads.length === 1 && r.j.leads[0].phone === '010-9999-8888', '익명의 삭제·수정 무시');

  // 사무소 로그인: 틀린 코드 / 맞는 코드 / 직원 코드
  ok((await offA.post({ a: 'plogin', code: '99999' })).j.ok === false, '틀린 코드');
  r = await offA.post({ a: 'plogin', code: '11111' }); ok(r.j.ok && r.j.pid === 'pA' && r.j.role === '대표', '대표 로그인');
  r = await staff.post({ a: 'plogin', code: '33333' }); ok(r.j.ok && r.j.role === '직원' && r.j.name === '직원1', '직원 로그인');
  r = await offB.post({ a: 'plogin', code: '22222' }); ok(r.j.ok && r.j.pid === 'pB', 'B 로그인');
  // 사무소가 보는 요청: 내용은 보이고 연락처는 안 보임
  r = await offA.pull();
  ok(r.j.me.pid === 'pA' && r.j.leads.length === 1, '사무소: 요청 보임');
  ok(r.j.leads[0].note && r.j.leads[0].name === '' && r.j.leads[0].phone === '' && r.j.leads[0].addrFull === undefined, '사무소: 연락처 가려짐');
  ok(!/9999|홍길동|301호/.test(JSON.stringify(r.j.leads)), '사무소: 연락처 문자열 없음');
  const meA = r.j.partners.find(p => p.id === 'pA'), otB = r.j.partners.find(p => p.id === 'pB');
  ok(meA.code === '11111' && meA.credit === 10 && otB.code === undefined && otB.credit === 0 && otB.phone === undefined, '사무소: 내 것만 전부');
  r = await staff.pull(); const meS = r.j.partners.find(p => p.id === 'pA');
  ok(meS.code === undefined && meS.staff.length === 1 && meS.staff[0].c === '33333', '직원: 대표 코드 안 보임');

  // 제안 보내기
  const prop = (pid, id, extra) => Object.assign({ id, partnerId: pid, p: '위조이름', lo: 3000000, hi: 4000000, mid: 3500000, amt: '300~400만', period: '2~3주', comment: '현장 확인 후 진행하겠습니다', items: [], coin: 9, charged: 5, pay: 'open', opened: '위조', chosen: '위조', ts: 1, at: '12.23 10:10' }, extra || {});
  const leadA = (await offA.pull()).j.leads[0];
  r = await offA.push({ leads: [Object.assign({}, leadA, { name: '해커', phone: '010-0000-0000', stage: '종료', props: [prop('pA', 'praaaa1'), prop('pB', 'prbbbb1')], log: [['12.23 10:10', 'A사무소 제안']] })], partners: [{ id: 'pA', d: { sent: 5, credit: 100 } }] });
  ok(r.j.ok, '제안 저장');
  let L = (await adm.pull()).j.leads[0];
  ok(L.props.length === 1 && L.props[0].partnerId === 'pA' && L.props[0].p === 'A사무소' && !L.props[0].opened && !L.props[0].chosen && L.props[0].coin === 1 && L.props[0].charged === 0, '제안: 본인 것 1건만, 위조값 정리');
  ok(L.name === '홍길동' && L.phone === '010-9999-8888' && L.stage === '제안중', '사무소는 요청 본문을 못 바꿈');
  let PA = (await adm.pull()).j.partners.find(p => p.id === 'pA');
  ok(PA.sent === 1 && PA.credit === 10, '제안 수는 서버가 셈 · 코인 충전 위조 무시');
  ok(sent.some(m => m.kind === '제안 도착→고객'), '제안 도착 알림');
  // B는 코인 1개라 예약(2코인) 부족 → 거절
  const leadB = (await offB.pull()).j.leads[0];
  ok(leadB.props.length === 1 && leadB.props[0].hid === 1 && leadB.props[0].lo === undefined, '다른 사무소 제안 금액은 안 보임');
  r = await offB.push({ leads: [Object.assign({}, leadB, { props: leadB.props.concat([prop('pB', 'prbbbb2')]) })] });
  ok((r.j.denied || []).some(x => /코인 부족/.test(x)), '코인 부족 제안 거절');
  ok((await adm.pull()).j.leads[0].props.length === 1, 'B 제안 저장 안 됨');
  // 사무소가 남의 사무소 정보·내 코드·내 코인을 바꾸려 해도 무시, 소개는 바뀜
  r = await offA.push({ partners: [{ rec: Object.assign({}, meA, { intro: '소개 수정', code: '77777', credit: 999, on: true }), d: { credit: 50 }, ch: ['intro', 'code', 'credit'] }, { rec: { id: 'pB', name: '망가뜨림', code: '11111' }, d: {}, ch: ['name', 'code'] }] });
  PA = (await adm.pull()).j.partners.find(p => p.id === 'pA'); const PB = (await adm.pull()).j.partners.find(p => p.id === 'pB');
  ok(PA.intro === '소개 수정' && PA.code === '11111' && PA.credit === 10 && PB.name === 'B사무소' && PB.code === '22222', '사무소 정보: 본인 소개만 변경');
  // 직원 코드가 다른 사무소 코드와 겹치면 서버가 새로 정함
  r = await offA.push({ partners: [{ rec: Object.assign({}, PA, { staff: [{ n: '직원1', c: '33333' }, { n: '직원2', c: '22222' }] }), d: {}, ch: ['staff'] }] });
  PA = (await adm.pull()).j.partners.find(p => p.id === 'pA');
  ok(PA.staff.length === 2 && PA.staff[1].c !== '22222' && /^\d{5}$/.test(PA.staff[1].c), '겹치는 직원 코드 재발급');
  // 직원은 직원 목록을 못 바꿈
  r = await staff.push({ partners: [{ rec: Object.assign({}, PA, { staff: [] }), d: {}, ch: ['staff'] }] });
  ok((await adm.pull()).j.partners.find(p => p.id === 'pA').staff.length === 2, '직원은 직원 목록 변경 불가');

  // 고객: 제안 열람 → 1코인, 상담 → 1코인 + 연락처 공개
  let mine = (await cust.pull()).j.leads[0];
  ok(mine.props.length === 1 && mine.props[0].lo === 3000000, '고객: 받은 제안 금액 보임');
  ok((await cust.pull()).j.partners.find(p => p.id === 'pA').phone === undefined, '상담 전: 사무소 전화 안 보임');
  mine.props[0].opened = '12.23 10:20'; r = await cust.push({ leads: [mine] });
  PA = (await adm.pull()).j.partners.find(p => p.id === 'pA'); ok(PA.credit === 9, '열람 1코인 차감');
  ok((await offA.pull()).j.leads[0].phone === '', '열람만으로는 연락처 안 열림');
  mine = (await cust.pull()).j.leads[0]; mine.props[0].chosen = '12.23 10:30'; r = await cust.push({ leads: [mine] });
  PA = (await adm.pull()).j.partners.find(p => p.id === 'pA'); ok(PA.credit === 8 && PA.chosen === 1, '상담 1코인 차감');
  r = await offA.pull(); ok(r.j.leads[0].phone === '010-9999-8888' && r.j.leads[0].name === '홍길동' && r.j.leads[0].addrFull === '송파구 가락동 1-1 301호', '상담 후: 그 사무소에만 연락처');
  ok(r.j.misc.grants.includes('5001:pA'), '연락처 공개 표시');
  ok((await offB.pull()).j.leads[0].phone === '' && !(await offB.pull()).j.misc.grants.length, '다른 사무소에는 여전히 가려짐');
  ok((await cust.pull()).j.partners.find(p => p.id === 'pA').phone === '010-1111-2222', '상담 후: 고객에게 사무소 전화');
  ok(sent.some(m => m.kind === '상담 신청→사무소'), '상담 신청 알림');
  // 같은 열람·상담을 다시 보내도 추가 차감 없음
  await cust.push({ leads: [mine] }); ok((await adm.pull()).j.partners.find(p => p.id === 'pA').credit === 8, '중복 차감 없음');

  // 다른 기기의 고객: 휴대폰 인증 뒤에 보임
  ok((await cust2.pull()).j.leads.length === 0, '인증 전 안 보임');
  r = await cust2.post({ a: 'otp', phone: '010-9999-8888' }); ok(r.j.ok, '인증번호 발송');
  const code = /인증번호 (\d{6})/.exec(sent.filter(m => m.kind === '인증번호').pop().text)[1];
  ok((await cust2.post({ a: 'otpv', phone: '010-9999-8888', code: '000000' })).j.ok === false, '틀린 인증번호');
  ok((await cust2.post({ a: 'otpv', phone: '010-9999-8888', code })).j.ok, '인증 성공');
  r = await cust2.pull(); ok(r.j.leads.length === 1 && r.j.mine.includes(5001) && r.j.me.ph === 1, '인증 후 내 요청 보임');

  // 변경이 없으면 same, 로그아웃하면 다시 걸러짐
  r = await offA.pull(); const w = r.j.me.w, v = r.j.v;
  ok((await offA.pull({ v: String(v), w })).j.same === true, '변경 없으면 same');
  await offA.post({ a: 'logout', what: 'p' });
  r = await offA.pull({ v: String(v), w }); ok(!r.j.same && r.j.me.pid === '' && r.j.leads.length === 0, '로그아웃 후 요청 안 보임');
  // 권한이 닫힌 사무소는 로그인 불가, 로그인돼 있던 브라우저도 풀림
  PB.on = false; await adm.push({ pw: 'adm-pw-test', partners: [{ rec: PB, d: {}, ch: ['on'] }] });
  ok((await offB.pull()).j.me.pid === '', '권한 닫히면 로그인 풀림');
  ok((await B().post({ a: 'plogin', code: '22222' })).j.closed === true, '닫힌 사무소 로그인 거절');

  // 가입 신청: 본인만 봄, 관리자가 승인하면 본인에게 코드 보임
  const ap = B(); r = await ap.push({ misc: { apps: { up: [{ id: 'a1', office: 'C사무소', ceo: '최C', phone: '010-5555-6666', fields: [], status: '승인', pid: 'pA' }] } } });
  ok((await adm.pull()).j.misc.apps.length === 0, '승인 상태로 위조한 신청 거절');
  r = await ap.push({ misc: { apps: { up: [{ id: 'a1', office: 'C사무소', ceo: '최C', phone: '010-5555-6666', fields: [], status: '신규' }] } } });
  ok(r.j.misc.apps.length === 1 && (await anon.pull()).j.misc.apps.length === 0 && (await adm.pull()).j.misc.apps.length === 1, '가입 신청: 본인·관리자만');
  const a1 = (await adm.pull()).j.misc.apps[0];
  await adm.push({ pw: 'adm-pw-test', partners: [{ rec: { id: 'pC', ts: Date.now(), code: '44444', name: 'C사무소', phone: '010-5555-6666', on: true, credit: 10, sent: 0, chosen: 0, won: 0 } }], misc: { apps: { up: [Object.assign({}, a1, { status: '승인', pid: 'pC' })] } } });
  r = await ap.pull(); ok(r.j.partners.find(p => p.id === 'pC').code === '44444' && r.j.partners.find(p => p.id === 'pA').code === undefined, '승인된 신청자에게만 코드');
  ok(sent.some(m => m.kind === '가입 승인→신청자'), '승인 알림');
  // 구매 신청: 본인 사무소 것만
  const offA2 = B(); await offA2.post({ a: 'plogin', code: '11111' });
  r = await offA2.push({ misc: { buys: { up: [{ id: 'b1', pid: 'pA', name: '10코인', total: 59400, st: '대기' }, { id: 'b2', pid: 'pB', name: '위조', total: 1, st: '완료' }] }, notify: { on: false }, admins: { up: [{ id: 'x' }] } } });
  const mb = (await adm.pull()).j.misc; ok(mb.buys.length === 1 && mb.buys[0].id === 'b1' && mb.admins.length === 0 && !(mb.notify && mb.notify.on === false), '구매 신청·관리자 전용 항목 거르기');
  ok((await anon.pull()).j.misc.buys.length === 0 && (await offA2.pull()).j.misc.buys.length === 1, '구매 신청: 본인만');

  // 카카오: 서버가 적어 둔 계정으로만 로그인
  const kk = B(); ok((await kk.post({ a: 'kklogin' })).j.ok === false, '카카오 확인 없이 로그인 불가');
  await kk.pull(); const g = kon._guard; { const s = await g.open(st, { headers: { cookie: kk.cookie() } }, null); s.kid = 'K-A'; s.kn = '김A'; await g.save(st, s); }
  r = await kk.post({ a: 'kklogin' }); ok(r.j.ok && r.j.pid === 'pA', '카카오로 사무소 로그인');
  // 다른 사이트에서 보낸 요청 거절
  { let status = 0; const req = { method: 'POST', headers: { origin: 'https://evil.example', host: 'kon.test' }, body: { a: 'me' }, query: {} }; const res = { setHeader() {}, getHeader() {}, status: s => { status = s; return res; }, json: () => res }; await kon(req, res, st); ok(status === 403, '다른 사이트 요청 거절'); }
  // 사무소 코드는 관리자 화면이 잘못 올려 보내도 바뀌지 않는다 (v139: 탭 두 개를 열었을 때 코드가 바뀌던 문제)
  { const P0 = (await adm.pull()).j.partners.find(p => p.id === 'pA'); await adm.push({ pw: 'adm-pw-test', partners: [{ rec: Object.assign({}, P0, { code: '98765' }), d: {}, ch: ['code'] }] });
    ok((await adm.pull()).j.partners.find(p => p.id === 'pA').code === '11111', '사무소 코드 고정');
    await adm.push({ pw: 'adm-pw-test', partners: [{ rec: { id: 'pN', ts: Date.now(), name: '코드없는 새 사무소', on: true, credit: 10, sent: 0, chosen: 0, won: 0 } }, { rec: { id: 'pM', ts: Date.now(), code: '11111', name: '겹치는 코드', on: true, credit: 10, sent: 0, chosen: 0, won: 0 } }] });
    const PP = (await adm.pull()).j.partners; ok(/^\d{5}$/.test(PP.find(p => p.id === 'pN').code) && PP.find(p => p.id === 'pM').code !== '11111', '새 사무소 코드는 서버가 겹치지 않게 정함'); }
  // 같은 브라우저의 다른 탭(관리자 표 없음)은 관리자가 아니다
  { const r2 = await adm.raw('GET', null, { c: '138' }); ok(r2.j.me.adm === false && r2.j.leads.length === 0 && !/11111/.test(JSON.stringify(r2.j.partners)), '관리자 표 없는 탭은 일반 자료만'); ok((await adm.pull()).j.me.adm === true, '관리자 탭은 그대로 관리자'); }
  // 관리자 로그아웃 후에는 전체가 안 보임
  await adm.post({ a: 'logout', what: 'a' }); r = await adm.pull(); ok(r.j.me.adm === false && r.j.leads.length === 0, '관리자 로그아웃');
  console.log('서버 보호 검사 통과:', pass);
})().catch(e => { console.error('실패:', e.message); process.exit(1); });
