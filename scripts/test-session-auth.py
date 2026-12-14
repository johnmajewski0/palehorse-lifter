"""Non-destructive smoke test. Password entered privately; no meet writes."""
import getpass
import http.cookiejar
import json
import sys
import urllib.error
import urllib.parse
import urllib.request

base = (sys.argv[1] if len(sys.argv)>1 else 'http://localhost:8087').rstrip('/')
username = input('Website username: ').strip()
password = getpass.getpass('Website password: ')
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None
jar = http.cookiejar.CookieJar()
opener = urllib.request.build_opener(NoRedirect(),urllib.request.HTTPCookieProcessor(jar))
def request(path,data=None,origin=None,extra=None,client=opener):
    headers = dict(extra or {})
    if origin: headers['Origin']=origin
    payload = urllib.parse.urlencode(data).encode() if data is not None else None
    if payload is not None: headers['Content-Type']='application/x-www-form-urlencoded'
    req = urllib.request.Request(base+path,data=payload,headers=headers)
    try:
        with client.open(req,timeout=20) as r: return r.status,r.headers,r.read()
    except urllib.error.HTTPError as e: return e.code,e.headers,e.read()
def expect(actual,expected,label):
    if actual != expected: raise SystemExit(f'FAIL {label}: expected {expected}, got {actual}')
    print('PASS:',label)
expect(request('/')[0],303,'anonymous website redirects')
expect(request('/api/meets')[0],401,'anonymous API blocked')
expect(request('/api/auth/login')[0],200,'login page reachable')
expect(request('/api/auth/login',{'username':username,'password':password},'https://invalid.example')[0],403,'cross-origin login blocked')
expect(request('/api/auth/login',{'username':username,'password':'not-the-correct-password'},base)[0],401,'wrong password rejected')
status,headers,_=request('/api/auth/login',{'username':username,'password':password,'remember':'yes'},base)
expect(status,303,'valid password accepted')
cookie = headers.get('Set-Cookie','').lower()
assert 'httponly' in cookie and 'samesite=lax' in cookie and ('secure' in cookie if base.startswith('https:') else True), 'cookie attributes missing'
expect(request('/')[0],200,'authenticated website')
status,_,body=request('/api/meets'); expect(status,200,'authenticated API'); assert isinstance(json.loads(body),list)
expect(request('/api/auth/logout',{},'https://invalid.example')[0],403,'cross-origin logout blocked')
old_cookie='; '.join(c.name+'='+c.value for c in jar)
expect(request('/api/auth/logout',{},base)[0],303,'logout')
expect(request('/api/meets')[0],401,'logged-out API blocked')
plain=urllib.request.build_opener(NoRedirect())
expect(request('/api/meets',extra={'Cookie':old_cookie},client=plain)[0],401,'old session revoked server-side')
print('All session smoke checks passed; no competition changes made.')
