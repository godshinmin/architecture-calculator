# 화면 흐름 검사: 관리자·사무소·고객 브라우저 3개가 실제 화면 코드로 서버와 주고받는다
import json, sys, time, urllib.request
from playwright.sync_api import sync_playwright
B='http://localhost:8765'; n=0
def ok(c,m):
    global n
    if not c: print('실패:',m); sys.exit(1)
    n+=1
def get(p): return json.loads(urllib.request.urlopen(B+p).read())
def ready(pg): pg.wait_for_function('SY.ready===true', timeout=15000)
def settle(pg):
    pg.evaluate('async()=>{ for(let k=0;k<3;k++){ await sySync(); for(let i=0;i<60&&(SY.busy||SY.again);i++) await new Promise(r=>setTimeout(r,100)); } }')
with sync_playwright() as p:
    br=p.chromium.launch(); errs=[]
    def ctx(name):
        c=br.new_context(viewport={'width':420,'height':900}); pg=c.new_page()
        pg.on('pageerror', lambda e: errs.append(name+': '+str(e)))
        pg.on('console', lambda m: errs.append(name+' console: '+m.text) if m.type=='error' and 'favicon' not in m.text and '404' not in m.text else None)
        pg.goto(B+'/'); ready(pg); return pg
    adm=ctx('관리자'); off=ctx('사무소'); cus=ctx('고객')
    # 관리자 로그인 (화면의 로그인 폼 사용)
    adm.evaluate("go('admin')"); adm.fill('#apw','adm-pw-test'); adm.press('#apw','Enter')
    adm.wait_for_function('S.adm&&S.adm.ok===true'); settle(adm)
    ok(adm.evaluate('SY.me.adm')==True,'관리자: 서버가 관리자로 인식')
    adm.evaluate("""()=>{ DB.partners.push({id:'pA', ts:Date.now(), code:'11111', name:'A사무소', ceo:'김A', phone:'010-1111-2222', region:'서울 송파구', fields:['전체'], on:true, credit:10, sent:0, chosen:0, won:0});
      DB.partners.push({id:'pB', ts:Date.now()+1, code:'22222', name:'B사무소', ceo:'박B', phone:'010-3333-4444', region:'부산', fields:['전체'], on:true, credit:10, sent:0, chosen:0, won:0}); }"""); settle(adm)
    # 고객 화면에는 코드·전화·잔액이 없다
    settle(cus); P=cus.evaluate('JSON.stringify(DB.partners)')
    ok('A사무소' in P and '11111' not in P and '010-1111' not in P,'고객 화면: 사무소 코드·전화 없음')
    # 사무소: 틀린 코드 → 맞는 코드 (화면 입력)
    off.evaluate("go('archLogin')"); off.fill('#pcode','99999'); off.click('[data-act="pCode"]'); time.sleep(1.5)
    ok(off.evaluate('!S.partner'),'틀린 코드로는 로그인 안 됨')
    off.fill('#pcode','11111'); off.click('[data-act="pCode"]'); off.wait_for_function("S.partner&&S.partner.id==='pA'", timeout=10000); settle(off)
    ok(off.evaluate("S.view")=='archList','로그인 후 요청 목록')
    ok(off.evaluate("activePartner().credit")==10 and off.evaluate("DB.partners.find(p=>p.id==='pB').code")is None,'사무소: 내 코인 보임 · 남의 코드 없음')
    # 고객: 요청 접수 (화면 저장 함수 그대로)
    lid=cus.evaluate("""()=>{ const id=addLeadFrom({idem:'t1', bldg:null, via:'direct', tok:'', contact:{name:'홍길동', phone:'010-9999-8888'}, type:'usage', region:'서울 송파구', src:'form', kw:'', sub:'카페로 용도변경', std:[2000000,4000000], unk:0, consent:{}, selfSum:'', photos:[], addrFull:'가락동 1-1 301호', note:'1층 사무실을 카페로', pre:null, brief:null}); briefOf(DB.leads.find(l=>l.id===id)); S.myReqs=(S.myReqs||[]).concat(id); S.cust={via:'phone', name:'홍길동', phone:'010-9999-8888'}; return id; }"""); settle(cus)
    ok(cus.evaluate('S.myReqs.length')==1 and cus.evaluate('DB.leads.length')==1,'고객: 접수 후 내 요청 1건')
    ok(any(m['kind']=='새 요청→사무소' for m in get('/__t/sms')),'새 요청 알림 발송')
    # 사무소: 요청은 보이고 연락처는 안 보임 → 제안
    settle(off)
    ok(off.evaluate('DB.leads.length')==1 and off.evaluate("DB.leads[0].phone")=='' and '9999' not in off.evaluate('JSON.stringify(DB.leads)'),'사무소: 연락처 가려진 요청')
    off.evaluate("go('archList')"); ok('송파구' in off.inner_text('main'),'요청 목록 화면 표시')
    off.evaluate(f"go('archPitch',{{akId:{lid}}})"); off.wait_for_timeout(300); ok('홍길동' not in off.inner_text('body'),'요청서 화면에 이름 없음')
    r=off.evaluate(f"createProposal({lid}, 'pA', {{p1:'300', p2:'350', period:'3주', comment:'현장 확인 후 바로 진행하겠습니다', items:[], reason:'현장 조건 반영'}})")
    ok(r.get('ok'),'제안 만들기: '+str(r.get('err'))); off.evaluate('render()'); settle(off)
    ok(off.evaluate("activePartner().sent")==1,'제안 수 1')
    # 고객: 제안 도착 → 열람 → 상담
    settle(cus); ok(cus.evaluate('DB.leads[0].props.length')==1 and cus.evaluate('DB.leads[0].props[0].lo')==3000000,'고객: 제안 금액 보임')
    cus.evaluate(f"go('pitches',{{viewReq:{lid}}})"); cus.wait_for_timeout(300); ok('A사무소' in cus.inner_text('body'),'받은 제안 화면')
    pid=cus.evaluate('DB.leads[0].props[0].id')
    ok(cus.evaluate(f"custOpen('{pid}').ok"),'열람'); settle(cus)
    ok(cus.evaluate(f"custChoose('{pid}').ok"),'상담 선택'); cus.evaluate('render()'); settle(cus)
    ok(cus.evaluate("DB.partners.find(p=>p.id==='pA').phone")=='010-1111-2222','상담 후 고객에게 사무소 전화')
    ok('상담' in cus.inner_text('body'),'고객 화면 다시 그리기')
    # 사무소: 연락처 열림, 코인 2 차감
    settle(off); ok(off.evaluate('DB.leads[0].phone')=='010-9999-8888','사무소: 상담 뒤 연락처 보임')
    ok(off.evaluate('activePartner().credit')==8,'코인 2 차감 (열람1+상담1): '+str(off.evaluate('activePartner().credit')))
    for v in ['archList','archDash','archBuy','archSet']:
        off.evaluate(f"go('{v}')"); off.wait_for_timeout(200); ok(len(off.inner_text('body'))>50,v+' 화면')
    off.evaluate("go('archDash')"); ok('홍길동' in off.inner_text('body') or '9999' in off.inner_text('body'),'내 현황에 고객 연락처')
    # 직원 코드 추가 → 서버가 저장, 직원 로그인
    off.evaluate("""()=>{ const pa=activePartner(); pa.staff=(pa.staff||[]).concat([{n:'직원1', c:'22222'}]); }"""); settle(off)
    sc=off.evaluate("activePartner().staff[0].c"); ok(sc!='22222' and len(sc)==5,'겹치는 직원 코드는 서버가 새로 정함')
    stf=ctx('직원'); stf.evaluate("go('archLogin')"); stf.fill('#pcode',sc); stf.click('[data-act="pCode"]'); stf.wait_for_function("S.partner&&S.partner.role==='직원'", timeout=10000); settle(stf)
    ok(stf.evaluate("activePartner().code") is None,'직원에게 대표 코드 안 보임')
    # 관리자: 전체가 보이고 화면이 그려진다
    settle(adm); ok(adm.evaluate('DB.leads[0].phone')=='010-9999-8888' and adm.evaluate("DB.partners.find(p=>p.id==='pA').code")=='11111','관리자: 전체 보임')
    for t in ['dash','leads','partners','apps','content','gap','ops','diag','settings']:
        adm.evaluate(f"S.adm.tab='{t}'; render()"); adm.wait_for_timeout(150); ok(len(adm.inner_text('body'))>50,'관리자 '+t)
    # 가만히 두면 서버에 '저장'을 반복하지 않는다 (가려진 항목 때문에 계속 올려 보내는 일이 없어야 함)
    for pg in (adm,off,cus,stf): settle(pg)
    get('/__t/log'); time.sleep(14); lg=get('/__t/log')
    ok(len(lg)>3 and all(x.startswith('GET') for x in lg),'대기 중에는 조회만: '+str([x for x in lg if not x.startswith('GET')][:5]))
    # 새로고침해도 로그인·내 요청 유지
    off.reload(); ready(off); settle(off); ok(off.evaluate("S.partner&&S.partner.id")=='pA' and off.evaluate('activePartner().credit')==8,'사무소 새로고침 후 유지')
    cus.reload(); ready(cus); settle(cus); ok(cus.evaluate('S.myReqs.length')==1 and cus.evaluate('DB.leads.length')==1,'고객 새로고침 후 내 요청 유지')
    # 다른 기기 고객: 인증 전에는 없음 → 휴대폰 인증 뒤 보임 (화면 버튼 사용)
    c2=ctx('고객2'); ok(c2.evaluate('DB.leads.length')==0,'다른 기기: 처음엔 요청 없음')
    c2.evaluate("go('find')"); c2.fill('#fp','010-9999-8888'); c2.click('[data-act="findSend"]'); c2.wait_for_selector('#fc')
    code=[m for m in get('/__t/sms') if m.get('kind')=='인증번호'][-1]['text'].split('인증번호 ')[1][:6]
    c2.fill('#fc',code); c2.click('[data-act="findVerify"]'); c2.wait_for_function("S.view==='pitches'", timeout=10000)
    ok(c2.evaluate('S.myReqs.length')==1 and 'A사무소' in c2.inner_text('body'),'인증 뒤 내 요청과 제안 보임')
    # 사무소 로그아웃 → 요청이 화면에서 사라짐, 서버도 로그아웃 상태
    off.evaluate("go('archSet')"); off.evaluate("document.querySelector('[data-act=\"pLogout\"]')?document.querySelector('[data-act=\"pLogout\"]').click():(()=>{throw new Error('로그아웃 버튼 없음')})()")
    off.wait_for_function("!S.partner"); off.wait_for_timeout(1500); settle(off)
    ok(off.evaluate('DB.leads.length')==0 and off.evaluate('SY.me.pid')=='','로그아웃 뒤 요청 안 보임')
    # 서버 로그인 없이 화면 상태만 조작해도 자료는 내려오지 않고, 화면이 다시 로그아웃된다
    c3=ctx('조작'); c3.evaluate("S.partner={id:'pA', role:'대표'}; localStorage.setItem('kon_psess', JSON.stringify(S.partner)); SY.v=null"); settle(c3)
    ok(c3.evaluate('!S.partner') and c3.evaluate('DB.leads.length')==0,'화면만 조작한 로그인은 무효')
    # 링크의 코드로 자동 로그인 (#c=)
    c4=br.new_context().new_page(); c4.on('pageerror', lambda e: errs.append('링크: '+str(e))); c4.goto(B+'/#c=11111'); c4.wait_for_function("S.partner&&S.partner.id==='pA'", timeout=15000); ok(True,'링크 코드 로그인')
    # 카카오로 사무소 로그인: 서버가 확인한 계정이 연결된 사무소일 때만
    adm.evaluate("DB.partners.find(p=>p.id==='pB').kid='KK-B'"); settle(adm)
    c5c=br.new_context(); c5=c5c.new_page(); c5.on('pageerror', lambda e: errs.append('카카오: '+str(e))); c5.goto(B+'/'); ready(c5)
    c5.evaluate("S.kkPend={intent:'plogin', id:'KK-B', n:'박B'}; kkOfficeTry()"); c5.wait_for_timeout(2500); ok(c5.evaluate('!S.partner'),'주소만 위조한 카카오 로그인은 무효')
    c5.goto(B+'/__t/kk?id=KK-B&n=박B'); c5.goto(B+'/'); ready(c5); c5.evaluate("S.kkPend={intent:'plogin', id:'KK-B', n:'박B'}; kkOfficeTry()"); c5.wait_for_function("S.partner&&S.partner.id==='pB'", timeout=10000); ok(True,'카카오 사무소 로그인')
    ok(not errs,'화면 오류 없음: '+str(errs[:4]))
    print('화면 흐름 검사 통과:',n); br.close()
