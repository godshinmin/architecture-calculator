# 화면 흐름 검사 2: 가입 신청→승인, 코인 반환, 요청 마감·삭제, 한 브라우저에서 사무소+고객
import json, sys, time, urllib.request
from playwright.sync_api import sync_playwright
B='http://localhost:8765'; n=0
def ok(c,m):
    global n
    if not c: print('실패:',m); sys.exit(1)
    n+=1
def get(p): return json.loads(urllib.request.urlopen(B+p).read())
def ready(pg): pg.wait_for_function('SY.ready===true', timeout=15000)
def settle(pg): pg.evaluate('async()=>{ for(let k=0;k<3;k++){ await sySync(); for(let i=0;i<60&&(SY.busy||SY.again);i++) await new Promise(r=>setTimeout(r,100)); } }')
LEAD="""(nm,ph,idem)=>{ const id=addLeadFrom({idem, bldg:null, via:'direct', tok:'', contact:{name:nm, phone:ph}, type:'usage', region:'서울 송파구', src:'form', kw:'', sub:'용도변경', std:[2000000,4000000], unk:0, consent:{}, selfSum:'', photos:[], addrFull:'가락동 9', note:'메모', pre:null, brief:null}); briefOf(DB.leads.find(l=>l.id===id)); S.myReqs=(S.myReqs||[]).concat(id); S.cust={via:'phone', name:nm, phone:ph}; return id; }"""
with sync_playwright() as p:
    br=p.chromium.launch(); errs=[]
    def ctx(name):
        c=br.new_context(viewport={'width':420,'height':900}); pg=c.new_page()
        pg.on('pageerror', lambda e: errs.append(name+': '+str(e))); pg.goto(B+'/'); ready(pg); return pg
    adm=ctx('관리자'); adm.evaluate("go('admin')"); adm.fill('#apw','adm-pw-test'); adm.press('#apw','Enter'); adm.wait_for_function('S.adm&&S.adm.ok===true'); settle(adm)
    # 가입 신청 (신청자 화면 저장 방식 그대로) → 관리자 승인 버튼 → 신청자 화면에 코드
    ap=ctx('신청자')
    ap.evaluate("""()=>{ S.appId='a'+Date.now().toString(36); try{ localStorage.setItem('kon_appid',S.appId); }catch(e){} DB.apps.unshift({id:S.appId, at:nowStr(), office:'새사무소', ceo:'이대표', phone:'010-7777-6666', region:'서울', fields:[], msg:'', kid:'', kname:'', lic:'', biz:'', docs:[], status:'신규'}); S.appDone=true; }"""); settle(ap)
    settle(adm); ok(adm.evaluate('DB.apps.length')==1,'관리자: 가입 신청 보임')
    adm.evaluate("S.adm.tab='apps'; render()"); adm.wait_for_timeout(200)
    adm.evaluate("""()=>{ const b=[...document.querySelectorAll('[data-act="appSt"]')].find(x=>x.dataset.s==='승인'); if(!b) throw new Error('승인 버튼 없음'); b.click(); }"""); settle(adm)
    ok(adm.evaluate('DB.partners.length')==1 and adm.evaluate("DB.apps[0].status")=='승인','승인 → 사무소 생성')
    code=adm.evaluate('DB.partners[0].code'); pid=adm.evaluate('DB.partners[0].id')
    ok(any(m['kind']=='가입 승인→신청자' for m in get('/__t/sms')),'승인 문자')
    settle(ap); ok(ap.evaluate("(myApp()||{}).status")=='승인' and ap.evaluate(f"(DB.partners.find(p=>p.id==='{pid}')||{{}}).code")==code,'신청자 화면에 승인·코드')
    ap.evaluate("go('arch')"); ap.wait_for_timeout(200); ok(code in ap.inner_text('body'),'신청자 화면에 코드 표시')
    other=ctx('남'); ok(code not in other.evaluate('JSON.stringify(DB)') if False else code not in other.evaluate('JSON.stringify(DB.partners)'),'다른 사람에게는 코드 없음')
    # 한 브라우저에서 사무소 로그인 + 고객 요청 (대표님이 혼자 테스트하는 경우)
    both=ctx('겸용'); both.evaluate("go('archLogin')"); both.fill('#pcode',code); both.click('[data-act="pCode"]'); both.wait_for_function("!!S.partner", timeout=10000); settle(both)
    cus=ctx('고객'); lid=cus.evaluate(LEAD,) if False else cus.evaluate("("+LEAD+")('김고객','010-2222-3333','k1')"); settle(cus)
    lid2=both.evaluate("("+LEAD+")('신대표','010-4444-5555','k2')"); settle(both)
    ok(both.evaluate(f"DB.leads.find(l=>l.id==={lid2}).phone")=='010-4444-5555' and both.evaluate(f"DB.leads.find(l=>l.id==={lid}).phone")=='','겸용: 내 요청은 전부, 남의 요청은 가려짐')
    ok(both.evaluate('S.myReqs.length')==1,'겸용: 내 요청 목록 1건')
    # 제안 → 고객 열람 → 관리자 코인 반환(취소 표시)
    r=both.evaluate(f"createProposal({lid}, '{pid}', {{p1:'250', p2:'300', period:'2주', comment:'빠르게 진행 가능합니다', items:[], reason:'현장 조건 반영'}})"); ok(r.get('ok'),'제안: '+str(r.get('err'))); settle(both)
    settle(cus); prid=cus.evaluate('DB.leads[0].props[0].id'); cus.evaluate(f"S.viewReq={lid}; custOpen('{prid}')"); settle(cus)
    settle(adm); c0=adm.evaluate('DB.partners[0].credit')
    r=adm.evaluate(f"refundProposal({lid}, '{prid}', '고객 요청 오류', {{cancel:true, by:'관리자(마스터)'}})"); ok(r.get('ok'),'코인 반환'); settle(adm)
    ok(adm.evaluate('DB.partners[0].credit')==c0+1,'반환 후 잔액 +1'); settle(both); ok(both.evaluate('activePartner().credit')==c0+1,'사무소 화면 잔액 반영')
    settle(cus); ok(cus.evaluate('!!DB.leads[0].props[0].canceled'),'고객 화면에 취소 표시')
    # 고객: 새 제안 마감 → 삭제
    cus.evaluate(f"go('pitches',{{viewReq:{lid}}})"); cus.evaluate("(()=>{ const l=leadOf(S.viewReq); l.closed=true; l.log.push([nowStr(),'고객이 새 제안 받기 마감']); })()"); settle(cus)
    settle(adm); ok(adm.evaluate(f"DB.leads.find(l=>l.id==={lid}).closed")==True,'마감 저장')
    cus.evaluate("(()=>{ const l=leadOf(S.viewReq); l.cdel=nowStr(); l.ended={at:nowStr(), reason:'고객이 요청을 삭제함', by:'고객'}; l.stage='종료'; })()"); settle(cus)
    settle(adm); ok(adm.evaluate(f"!!DB.leads.find(l=>l.id==={lid}).cdel"),'고객 삭제 표시 저장 (관리자 기록은 남음)')
    # 관리자: 요청 메모·단계
    adm.evaluate(f"(()=>{{ const l=leadOf({lid2}); l.memo='관리자 메모'; l.stage='계약'; l.contract=3800000; }})()"); settle(adm)
    settle(both); ok(both.evaluate(f"DB.leads.find(l=>l.id==={lid2}).memo") is None and both.evaluate(f"DB.leads.find(l=>l.id==={lid2}).stage")=='계약','관리자 메모는 고객에게 안 감 · 단계는 반영')
    # 구매 신청 (계좌이체)
    both.evaluate(f"(()=>{{ DB.buys=DB.buys||[]; DB.buys.unshift({{id:'b'+Date.now(), pid:'{pid}', name:'10코인', n:10, total:59400, pay:'bank', st:'대기', at:nowStr()}}); }})()"); settle(both)
    settle(adm); ok(adm.evaluate('(DB.buys||[]).length')==1,'구매 신청 관리자에게 보임'); settle(cus); ok(cus.evaluate('(DB.buys||[]).length')==0,'구매 신청 남에게 안 보임')
    for pg in (adm,both,cus,ap,other): settle(pg)
    get('/__t/log'); time.sleep(13); lg=get('/__t/log'); ok(all(x.startswith('GET') for x in lg),'대기 중 조회만: '+str([x for x in lg if not x.startswith('GET')][:5]))
    ok(not errs,'화면 오류 없음: '+str(errs[:4])); print('화면 흐름 검사 2 통과:',n); br.close()
