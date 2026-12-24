import json, time, urllib.request
from playwright.sync_api import sync_playwright
B='http://localhost:8765'
def get(p): return json.loads(urllib.request.urlopen(B+p).read())
SPY="window.__r=0; const _r=render; render=function(){ window.__r++; return _r.apply(this,arguments); };"
with sync_playwright() as p:
    br=p.chromium.launch(); c=br.new_context(); a=c.new_page(); a.goto(B+'/'); a.wait_for_function('SY.ready===true')
    b=c.new_page(); b.goto(B+'/'); b.wait_for_function('SY.ready===true')
    a.evaluate("go('admin')"); a.fill('#apw','adm-pw-test'); a.press('#apw','Enter'); a.wait_for_function('S.adm&&S.adm.ok===true'); time.sleep(2)
    a.evaluate("DB.partners.push({id:'pA', ts:Date.now(), code:'11111', name:'A사무소', phone:'010-1111-2222', region:'서울', fields:['전체'], on:true, credit:10, sent:0, chosen:0, won:0}); sySync()"); time.sleep(3)
    a.evaluate(SPY); b.evaluate(SPY); get('/__t/log'); time.sleep(26)
    lg=get('/__t/log'); assert a.evaluate('__r')<=3 and b.evaluate('__r')<=3 and all(x.startswith('GET') for x in lg), '두 탭이 서로 로그아웃시키며 깜빡임'; assert a.evaluate('DB.partners[0].code')=='11111', '사무소 코드가 바뀜'
    print('같은 브라우저 2탭(관리자+일반) 26초: 관리자탭 render', a.evaluate('__r'), '일반탭 render', b.evaluate('__r'), '서버요청', len(lg), [x for x in lg if not x.startswith('GET')])
    print('관리자탭 관리자 유지:', a.evaluate('S.adm.ok'), a.evaluate('DB.partners.length&&DB.partners[0].code'), '| 일반탭 코드 보임?', b.evaluate('DB.partners.length&&DB.partners[0].code'))
    # 사무소: 탭1 로그인 → 먼저 열려 있던 탭2
    d=br.new_context(); t1=d.new_page(); t1.goto(B+'/'); t1.wait_for_function('SY.ready===true'); t2=d.new_page(); t2.goto(B+'/'); t2.wait_for_function('SY.ready===true')
    t1.evaluate("go('archLogin')"); t1.fill('#pcode','11111'); t1.click('[data-act=\"pCode\"]'); t1.wait_for_function("!!S.partner", timeout=10000); time.sleep(2)
    t1.evaluate(SPY); t2.evaluate(SPY); get('/__t/log'); time.sleep(26); lg=get('/__t/log')
    assert t1.evaluate('!!S.partner') and t1.evaluate('__r')<=3 and all(x.startswith('GET') for x in lg), '사무소 탭 깜빡임'
    print('사무소 2탭 26초: 로그인탭 render', t1.evaluate('__r'), '다른탭 render', t2.evaluate('__r'), '로그인 유지:', t1.evaluate('!!S.partner'), '다른탭:', t2.evaluate('!!S.partner'), [x for x in lg if not x.startswith('GET')])
    print('두 탭 검사 통과'); br.close()
