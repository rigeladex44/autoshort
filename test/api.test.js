import { refreshCookieAge } from '../lib/auth.js';
import mail, { createMailHandler } from '../api/mail.js';
import { plainMessage, refreshMailDomain, provider } from '../lib/mail.js';
import auth from '../api/auth.js';
import { buildAnalyticsBuckets } from '../lib/analytics.js';
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import links from '../api/links.js';
import redirect from '../api/redirect.js';
import analytics from '../api/analytics.js';
import config from '../api/config.js';
import image from '../api/image.js';
import domains from '../api/domains.js';
import todayStats from '../api/today-stats.js';
import integration from '../api/domain-integration.js';
import { encryptToken, decryptToken, domainDetails } from '../lib/vercel-domains.js';
import { normalizeDomain, verifyDomain, domainProof, publicIPv4 } from '../lib/domains.js';
import { verifyPassword, hashPassword } from '../lib/db.js';
import { normalizeUrl, normalizeSlug, csvCell } from '../lib/validation.js';
const realFetch = globalThis.fetch;
function req(method = 'GET', body, query = {}) { return { method, body, query, headers: { authorization: 'Bearer test-token', host: 'short.example', 'user-agent': 'Mobile Test' } }; }
function response() { return { code: 200, headers: {}, setHeader(k,v) { this.headers[k.toLowerCase()] = v; }, status(n) { this.code = n; return this; }, json(v) { this.body = v; return this; }, send(v) { this.body = v; return this; }, writeHead(n,h) { this.code=n; for (const [k,v] of Object.entries(h)) this.setHeader(k,v); }, end(v) { this.body=v; } }; }
const record = { id: 'one', slug: 'hello', destination_url: 'https://example.com/', is_active: true, clicks: 0 };
let calls;
beforeEach(() => { process.env.SUPABASE_URL = 'https://db.example'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'server-only'; process.env.ADMIN_TOKEN = 'test-token'; process.env.PLATFORM_HOSTS='short.example'; process.env.AUTOSHORT_VERCEL_PROJECT_ID='prj_Test'; process.env.AUTOSHORT_VERCEL_TEAM_ID='team_Test'; calls=[]; });
afterEach(() => { globalThis.fetch = realFetch; delete process.env.SUPABASE_URL; delete process.env.SUPABASE_SERVICE_ROLE_KEY; delete process.env.ADMIN_TOKEN; delete process.env.AUTOSHORT_VERCEL_PROJECT_ID; delete process.env.AUTOSHORT_VERCEL_TEAM_ID; delete process.env.VERCEL_DOMAINS_TOKEN; delete process.env.PLATFORM_HOSTS; delete process.env.RESEND_API_KEY; });
function mock(fn) { globalThis.fetch = async (url, options) => { calls.push({url:String(url), options}); if(String(url).includes('/rest/v1/shared_domains?'))return json([]); return fn(String(url), options); }; }
function json(value, status = 200) { return new Response(JSON.stringify(value), { status }); }
test('URL validation rejects executable schemes; slugs reject reserved routes', () => {
  assert.equal(normalizeUrl('example.com/path'), 'https://example.com/path');
  for (const value of ['javascript:alert(1)', 'data:text/html,bad', 'https://user:pass@example.com', 'http://']) assert.throws(() => normalizeUrl(value));
  for (const value of ['api','API','Redirect','AsSeTs','a','has space']) assert.throws(() => normalizeSlug(value));
  assert.equal(csvCell('=SUM(A1)'), '"\'=SUM(A1)"'); assert.equal(csvCell('a,"b'), '"a,""b"');
});
test('config never discloses database credentials', async () => { mock(() => json([{value:'go.example.com'}])); const res=response(); await config(req(),res); assert.equal(res.body.configured,true); assert.ok(!JSON.stringify(res.body).includes('server-only')); });
test('management rejects unauthorized access and missing server admin token', async () => {
  const request=req(); request.headers.authorization='Bearer wrong'; const res=response(); await links(request,res); assert.equal(res.code,401); assert.equal(calls.length,0);
  delete process.env.ADMIN_TOKEN; const missing=response(); await links(req(),missing); assert.equal(missing.code,401);
});
test('create preserves password expiry tags and preview; duplicate slug is reported', async () => {
  mock((url, options) => json([{ ...JSON.parse(options.body) }]));
  const res=response(); await links(req('POST',{ ...record, password:'1234', tags:['promo'], expires_at:'2030-01-01', og_image:'https://example.com/a.png' }),res);
  assert.equal(res.code,201); assert.equal(res.body.link.password,undefined); assert.equal(res.body.link.has_password,true); assert.ok(verifyPassword('1234', JSON.parse(calls[0].options.body).password)); assert.deepEqual(res.body.link.tags,['promo']);
  mock(() => json({code:'23505'},409)); const dup=response(); await links(req('POST',record),dup); assert.equal(dup.code,409);
});
test('edit updates slug and delete propagates database failures', async () => {
  mock((url, options) => json([{id:'one',...JSON.parse(options.body)}]));
  const edit=response(); await links(req('PATCH',{...record,slug:'renamed'}),edit); assert.equal(edit.body.link.slug,'renamed');
  mock(() => json({error:'failure'},400)); const res=response(); await links(req('DELETE',null,{id:'one'}),res); assert.equal(res.code,502);
});
test('paused expired and password gates never log or reveal destination', async () => {
  for (const [fields, flag] of [[{is_active:false},'paused'],[{expires_at:'2000-01-01'},'expired'],[{password:'secret'},'protected']]) {
    calls=[]; mock(() => json([{...record,...fields}]));
    const res=response(); await redirect(req('GET',null,{slug:'hello'}),res); assert.equal(res.code,302); assert.ok(res.headers.location.includes(flag+'=true')); assert.equal(calls.length,1);
  }
});
test('password unlock requires exact password and awaits one atomic click RPC', async () => {
  mock(url => url.includes('rpc/') ? json(null) : json([{...record,password:hashPassword('secret')}]));
  const denied=response(); await redirect(req('POST',{password:'wrong'},{slug:'hello'}),denied); assert.equal(denied.code,403); assert.equal(calls.length,1);
  calls=[]; const allowed=response(); await redirect(req('POST',{password:'secret'},{slug:'hello',src:'qr'}),allowed);
  assert.equal(allowed.body.destination_url, record.destination_url); assert.equal(calls.length,2); assert.ok(calls[1].url.endsWith('/rpc/record_click')); assert.equal(JSON.parse(calls[1].options.body).p_is_qr,true);
});
test('normal redirect logs once; preview bots and HEAD never log', async () => {
  mock(url => url.includes('rpc/') ? json(null) : json([record]));
  const res=response(); await redirect(req('GET',null,{slug:'hello'}),res); assert.equal(res.code,307); assert.equal(calls.length,2); assert.equal(res.headers.location,record.destination_url);
  calls=[]; const bot=req('GET',null,{slug:'hello'}); bot.headers['user-agent']='WhatsApp'; const preview=response(); await redirect(bot,preview); assert.equal(preview.code,200); assert.match(preview.body,/og:title/); assert.equal(calls.length,1);
  calls=[]; await redirect(req('HEAD',null,{slug:'hello'}),response()); assert.equal(calls.length,1);
});
test('analytics pages past database row limit and reports errors', async () => {
  mock(url => json(url.includes('offset=0') ? Array.from({length:1000}, (_,id)=>({id})) : [{id:1001}]));
  const res=response(); await analytics(req(),res); assert.equal(res.body.totalClicks,1001); assert.equal(calls.length,2);
  mock(() => json({},500)); const failed=response(); await analytics(req(),failed); assert.equal(failed.code,502);
});
test('no database uses explicit local mode and never calls a demo database', async () => {
  delete process.env.SUPABASE_URL; const res=response(); await links(req(),res); assert.equal(res.body.mode,'local'); assert.equal(calls.length,0);
  const fallback=response(); await redirect(req('GET',null,{slug:'hello'}),fallback); assert.match(fallback.headers.location,/redirect.html/);
});

test('editing other fields preserves a protected password and never exposes its hash', async () => {
  const secret = hashPassword('keep-me');
  mock((url, options) => json([{ ...record, ...JSON.parse(options.body || '{}'), password: secret }]));
  const res = response(); await links(req('PATCH', record), res);
  assert.equal(Object.hasOwn(JSON.parse(calls[0].options.body), 'password'), false);
  assert.equal(res.body.link.has_password, true); assert.equal(res.body.link.password, undefined);
});

test('domains reject malformed hostnames and private or reserved addresses', async () => {
  assert.equal(normalizeDomain('https://GO.example.com/'), 'go.example.com');
  for (const host of ['localhost','127.0.0.1','https://example.com/path','example.com:443','user@example.com','-bad.example.com','http://example.com','example..com','metadata.google.internal/private']) assert.throws(() => normalizeDomain(host));
  for (const ip of ['127.0.0.1','10.0.0.1','169.254.169.254','192.168.1.1','100.64.0.1','224.0.0.1','::1']) assert.equal(publicIPv4(ip), false);
  let probed = false;
  await assert.rejects(verifyDomain('go.example.com', {resolve:async()=>['127.0.0.1'],probe:async()=>{probed=true;}}), /publik/);
  assert.equal(probed,false);
});
test('domain verification requires DNS, HTTPS and a proof from this backend', async () => {
  const resolve=async()=>['8.8.8.8'];
  assert.equal(await verifyDomain('go.example.com', {resolve,probe:async(host,ip,challenge)=>({configured:true,domainProof:domainProof(challenge)})}), 'go.example.com');
  await assert.rejects(verifyDomain('go.example.com', {resolve,probe:async()=>({configured:true,domainProof:'wrong'})}), /backend AutoShort/);
  await assert.rejects(verifyDomain('go.example.com', {resolve:async()=>{throw new Error('NXDOMAIN');}}), /DNS/);
  await assert.rejects(verifyDomain('go.example.com', {resolve,probe:async()=>{throw new Error('certificate expired');}}), /certificate expired/);
});
test('domain management requires admin and cloud; reset deletes only the domain setting', async () => {
  const denied=req('DELETE');denied.headers.authorization='Bearer wrong';const res=response();await domains(denied,res);assert.equal(res.code,401);assert.equal(calls.length,0);
  mock(()=>json(null));const reset=response();await domains(req('DELETE'),reset);assert.equal(reset.code,200);assert.equal(reset.body.customDomain,'localhost:3000');assert.ok(!calls.some(c=>c.options.method==='DELETE'));
  calls=[];const invalid=response();await domains(req('POST',{domain:'127.0.0.1'}),invalid);assert.equal(invalid.code,400);assert.ok(!calls.some(c=>c.options.method==='POST'));
  delete process.env.SUPABASE_URL;const local=response();await domains(req('POST',{domain:'go.example.com'}),local);assert.equal(local.code,503);
});
test('public config shares the saved domain and exposes only a valid challenge proof', async () => {
  mock(()=>json([{value:'go.example.com'}]));const res=response();await config(req(),res);assert.equal(res.body.customDomain,'go.example.com');
  const challenge='a'.repeat(48);const proof=response();await config(req('GET',null,{domain_challenge:challenge}),proof);assert.equal(proof.body.domainProof,domainProof(challenge));assert.ok(!JSON.stringify(proof.body).includes('server-only'));
  const bad=response();await config(req('GET',null,{domain_challenge:'bad'}),bad);assert.equal(bad.code,400);
  mock(()=>json({},500));const failed=response();await config(req(),failed);assert.equal(failed.code,502);
});

test('Vercel secret encryption rejects tampering and is never returned to dashboard', async () => {
  const token='secret-vercel-token-for-test';const sealed=encryptToken(token);
  assert.ok(!sealed.includes(token));assert.equal(decryptToken(sealed),token);
  const parts=sealed.split('.');parts[2]=Buffer.from('tampered').toString('base64');assert.throws(()=>decryptToken(parts.join('.')));
  mock(()=>json([{encrypted_token:sealed}]));const state=response();await integration(req(),state);assert.deepEqual(state.body,{connected:true,managedByServer:false});assert.ok(!JSON.stringify(state.body).includes(token));
});
test('dashboard connection validates the existing project before encrypting token', async () => {
  const token='private-vercel-token-test';
  mock(url=>json(url.includes('domain_credentials')?null:url.includes('/domains')?{domains:[]}:{id:'prj_Test',name:'autoshort'}));
  const res=response();await integration(req('POST',{token}),res);assert.equal(res.code,200);assert.equal(res.body.connected,true);
  const saved=calls.find(c=>c.url.includes('domain_credentials'));assert.ok(saved);assert.ok(!saved.options.body.includes(token));assert.equal(decryptToken(JSON.parse(saved.options.body).encrypted_token),token);
  calls=[];mock(()=>json({error:{code:'forbidden',message:token}},403));const denied=response();await integration(req('POST',{token}),denied);assert.equal(denied.code,502);assert.ok(!JSON.stringify(denied.body).includes(token));assert.ok(!calls.some(c=>c.url.includes('domain_credentials')));
});
test('domain add registers in the configured existing project and returns actual DNS recommendations', async () => {
  process.env.VERCEL_DOMAINS_TOKEN='server-vercel-token';
  mock(url=>json(url.includes('/config')?{misconfigured:true,nameservers:['ns.provider.example'],recommendedCNAME:[{value:'specific.vercel-dns.com.'}]}:url.includes('/domains?')?{domains:[]}:{name:'go.example.com',apexName:'example.com',verified:false,verification:[{type:'TXT',domain:'_vercel.example.com',value:'ownership-test'}]}));
  const res=response();await domains(req('POST',{action:'add',domain:'go.example.com'}),res);assert.equal(res.code,200);assert.equal(res.body.domain.misconfigured,true);
  assert.deepEqual(res.body.domain.dns,[{type:'CNAME',name:'go',value:'specific.vercel-dns.com.',purpose:'routing'},{type:'TXT',name:'_vercel.example.com',value:'ownership-test',purpose:'ownership'}]);
  const add=calls.find(c=>c.options.method==='POST'&&c.url.includes('api.vercel.com'));assert.match(add.url,/v10\/projects\/prj_Test\/domains/);assert.deepEqual(JSON.parse(add.options.body),{name:'go.example.com'});assert.ok(!calls.some(c=>c.url.includes('app_settings')&&c.options.method==='POST'));
});
test('domain status confirms membership, checks Vercel verification and does not activate pending DNS', async () => {
  process.env.VERCEL_DOMAINS_TOKEN='server-vercel-token';
  mock(url=>json(url.includes('/config')?{misconfigured:true,recommendedIPv4:[{value:['8.8.8.8']}]}:{name:'example.com',apexName:'example.com',verified:false}));
  const res=response();await domains(req('POST',{action:'check',domain:'example.com'}),res);assert.equal(res.code,200);assert.equal(res.body.domain.httpsReady,false);assert.equal(res.body.domain.dns[0].type,'A');assert.equal(res.body.domain.dnsZone,'example.com');assert.ok(calls.some(c=>c.url.includes('/verify')));assert.ok(!calls.some(c=>c.url.includes('app_settings')&&c.options.method==='POST'));
  calls=[];mock(()=>json({error:{code:'not_found'}},404));await assert.rejects(domainDetails('other.example.com'));assert.equal(calls.length,1);assert.ok(!calls[0].url.includes('/config'));
});
test('domain removal protects primary/current/platform domains and removes only selected hostname', async () => {
  process.env.VERCEL_DOMAINS_TOKEN='server-vercel-token';
  mock(url=>json(url.includes('app_settings')?[{value:'primary.example.com'}]:url.includes('links?')?[]:{}));
  for(const domain of ['primary.example.com','short.example','project.vercel.app']){const r=response();await domains(req('DELETE',null,{domain}),r);assert.equal(r.code,409);}
  calls=[];const removed=response();await domains(req('DELETE',null,{domain:'test.example.com'}),removed);assert.equal(removed.code,200);assert.equal(removed.body.removed,'test.example.com');assert.ok(calls.some(c=>c.url.includes('/domains/test.example.com')&&c.options.method==='DELETE'));assert.ok(!calls.some(c=>c.url.includes('/links')&&c.options.method==='DELETE'));
});

test('missing Vercel ownership TXT remains an actionable pending status with DNS instructions', async () => {
  process.env.VERCEL_DOMAINS_TOKEN='server-vercel-token';
  mock(url=>url.includes('/verify?')?json({error:{code:'missing_txt_record'}},400):json(url.includes('/config')?{misconfigured:true,recommendedCNAME:[{value:'target.vercel-dns.com'}]}:{name:'go.example.com',apexName:'example.com',verified:false,verification:[{type:'TXT',domain:'_vercel.example.com',value:'ownership-check'}]}));
  const res=response();await domains(req('POST',{action:'check',domain:'go.example.com'}),res);assert.equal(res.code,200);assert.equal(res.body.domain.verified,false);assert.ok(res.body.domain.dns.some(d=>d.type==='TXT'&&d.value==='ownership-check'));
});

test('dashboard can clear a domain redirect without changing unrelated domain settings', async () => {
  process.env.VERCEL_DOMAINS_TOKEN='server-vercel-token';
  mock(url=>json(url.includes('/config')?{misconfigured:false}:{name:'example.com',apexName:'example.com',verified:true,redirect:null}));
  const res=response();await domains(req('POST',{action:'clear_redirect',domain:'example.com'}),res);assert.equal(res.code,200);
  const patch=calls.find(c=>c.options.method==='PATCH');assert.match(patch.url,/projects\/prj_Test\/domains\/example.com/);assert.deepEqual(JSON.parse(patch.options.body),{redirect:null});
});

test('mixed-case slug survives create, edit, public redirect and social image lookup', async () => {
  assert.equal(normalizeSlug('  PromoVIP-2026  '),'PromoVIP-2026');
  mock((url,options)=>json([{...record,...JSON.parse(options.body||'{}')}]));
  const created=response();await links(req('POST',{...record,slug:'PromoVIP-2026'}),created);assert.equal(created.code,201);assert.equal(created.body.link.slug,'PromoVIP-2026');assert.equal(JSON.parse(calls[0].options.body).slug,'PromoVIP-2026');
  const updated=response();await links(req('PATCH',{...record,slug:'NewPromoVIP'}),updated);assert.equal(updated.body.link.slug,'NewPromoVIP');
  calls=[];mock(url=>url.includes('rpc/')?json(null):json([{...record,slug:'PromoVIP-2026'}]));
  const visit=response();await redirect(req('GET',null,{slug:'PromoVIP-2026'}),visit);assert.equal(visit.code,307);assert.match(calls[0].url,/slug=eq.PromoVIP-2026/);assert.equal(calls.length,2);
  calls=[];mock(()=>json([{og_image:'data:image/png;base64,aGk='}]));
  const preview=response();await image(req('GET',null,{slug:'PromoVIP-2026'}),preview);assert.match(calls[0].url,/slug=eq.PromoVIP-2026/);assert.equal(preview.headers['content-type'],'image/png');
});

test('hourly buckets preserve event hour, local midnight boundaries, unique visitors and QR totals',()=>{
 const start=new Date(2026,0,10),end=new Date(2026,0,11);
 const clicks=[{id:'a',visitor_id:'same',clicked_at:new Date(2026,0,10,14,5).toISOString(),is_qr:true},{id:'b',visitor_id:'same',clicked_at:new Date(2026,0,10,14,59).toISOString()},{id:'c',visitor_id:'other',clicked_at:new Date(2026,0,11,0,0).toISOString()},{id:'outside',clicked_at:new Date(2026,0,12,0,0).toISOString()}];
 const buckets=buildAnalyticsBuckets(start,end,clicks);assert.equal(buckets.length,48);assert.equal(buckets[14].visitors,2);assert.equal(buckets[14].unique,1);assert.equal(buckets[14].qr,1);assert.equal(buckets[24].visitors,1);assert.equal(buckets.reduce((n,b)=>n+b.visitors,0),3);
 assert.equal(buildAnalyticsBuckets(start,start,clicks).length,24);
 const daily=buildAnalyticsBuckets(start,new Date(2026,0,12),clicks);assert.equal(daily.length,3);assert.equal(daily[0].hourly,false);assert.equal(daily[0].visitors,2);
});

test('verified user JWT scopes list/create/update/delete to that user and ignores submitted owner IDs', async()=>{
  const token='header.payload.signature',id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const request=(method='GET',body,query={})=>({...req(method,body,query),headers:{...req().headers,authorization:'Bearer '+token}});
  mock((url,options)=>url.includes('/auth/v1/user')?json({id,email:'a@example.test'}):json(options.method==='POST'?[{...JSON.parse(options.body)}]:[]));
  const list=response();await links(request(),list);assert.equal(list.code,200);assert.ok(calls.some(c=>c.url.includes('user_id=eq.'+id)));assert.equal(calls.find(c=>c.url.includes('/rest/')).options.headers.Authorization,'Bearer '+token);
  calls=[];const create=response();await links(request('POST',{...record,user_id:'other-user'}),create);assert.equal(create.code,201);assert.equal(create.body.link.user_id,id);
  calls=[];const edit=response();await links(request('PATCH',{...record,id:'other-record'}),edit);assert.equal(edit.code,404);assert.ok(calls.find(c=>c.url.includes('/rest/')).url.includes('user_id=eq.'+id));
  calls=[];const del=response();await links(request('DELETE',null,{id:'other-record'}),del);assert.equal(del.code,404);
});
test('login stores tokens only in HttpOnly cookies; session response and errors never expose tokens', async()=>{
  const access='header.payload.signature',refresh='private-refresh-token';
  mock(()=>json({user:{id:'user-a',email:'a@example.test'},access_token:access,refresh_token:refresh,expires_in:3600}));
  const result=response();await auth(req('POST',{email:'a@example.test',password:'correct-password'},{action:'login'}),result);assert.equal(result.code,200);assert.equal(result.body.user.id,'user-a');assert.ok(!JSON.stringify(result.body).includes(access));assert.ok(!JSON.stringify(result.body).includes(refresh));
  const cookie=result.headers['set-cookie'].join(';');assert.match(cookie,/HttpOnly/);assert.match(cookie,/SameSite=Lax/);
  const csrf=req('POST',{email:'a@example.test',password:'correct-password'},{action:'login'});csrf.headers.origin='https://evil.example';const denied=response();await auth(csrf,denied);assert.equal(denied.code,403);
});
test('ordinary accounts cannot configure platform credentials or inspect another user domain', async()=>{
  const request={...req('POST',{token:'should-not-store'}),headers:{...req().headers,authorization:'Bearer header.payload.signature'}};
  mock(url=>url.includes('/auth/v1/user')?json({id:'user-a',email:'a@example.test'}):json([]));
  const denied=response();await integration(request,denied);assert.equal(denied.code,403);assert.ok(!calls.some(c=>c.url.includes('api.vercel.com')));
  calls=[];request.body={action:'check',domain:'private.example.com'};const domain=response();await domains(request,domain);assert.equal(domain.code,404);assert.ok(!calls.some(c=>c.url.includes('api.vercel.com')));
});
test('analytics uses owner join with user JWT and public custom domains resolve only their owner links', async()=>{
  const id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  mock(url=>url.includes('/auth/v1/user')?json({id,email:'a@example.test'}):json([]));
  const request=req();request.headers.authorization='Bearer header.payload.signature';const stats=response();await analytics(request,stats);assert.equal(stats.code,200);assert.ok(calls.some(c=>c.url.includes('links.user_id=eq.'+id)));
  calls=[];mock(url=>url.includes('user_domains')?json([{user_id:id}]):url.includes('rpc/')?json(null):json([{...record,user_id:id}]));const visit=req('GET',null,{slug:'hello'});visit.headers.host='private.example.com';const out=response();await redirect(visit,out);assert.equal(out.code,307);assert.ok(calls.some(c=>c.url.includes('links?')&&c.url.includes('user_id=eq.'+id)));
});

test('shared domain is managed by owner, inherited by new users, and serves shared links', async()=>{
  const ownerUuid='11111111-1111-4111-8111-111111111111';
  process.env.OWNER_USER_ID=ownerUuid;
  process.env.VERCEL_DOMAINS_TOKEN='vercel-token';
  const userToken='header.user.signature';
  const userReq=(method='GET',body,query={})=>({...req(method,body,query),headers:{...req().headers,authorization:'Bearer '+userToken}});

  // 1. Ordinary user attempting to set shared domain gets 403 Forbidden
  mock(url=>{
    if(url.includes('/auth/v1/user')) return json({id:'user-2',email:'user@example.test'});
    if(url.includes('user_domains?domain=eq.shared.example.com')) return json([{domain:'shared.example.com'}]);
    if(url.includes('/domains/shared.example.com')) return json({name:'shared.example.com',verified:true,apexName:'example.com'});
    if(url.includes('/config')) return json({misconfigured:false,recommendedCNAME:[{value:'cname.vercel-dns.com'}]});
    return json([]);
  });
  const forbiddenRes=response();
  await domains(userReq('POST',{action:'activate',domain:'shared.example.com',scope:'shared'}),forbiddenRes);
  assert.equal(forbiddenRes.code,403);

  // Users without a private domain inherit the shared default.
  calls=[];
  mock(url=>{
    if(url.includes('/auth/v1/user')) return json({id:'user-3',email:'newuser@example.test'});
    if(url.includes('user_settings')) return json([]); // user has no custom domain
    if(url.includes('app_settings')) return json([{value:'shared.example.com'}]);
    if(url.includes('user_domains')) return json([]);
    return json([]);
  });
  const listRes=response();
  await domains(userReq('GET'),listRes);
  assert.equal(listRes.code,200);
  assert.equal(listRes.body.sharedDomain,'shared.example.com');
  assert.equal(listRes.body.customDomain,'shared.example.com');
  assert.equal(listRes.body.canManageShared,false);

  // 3. Requesting a link on the shared domain resolves link without filtering to a single private user_id
  calls=[];
  mock(url=>{
    if(url.includes('user_domains')) return json([]); // not a user private domain
    if(url.includes('app_settings')) return json([{value:'shared.example.com'}]);
    if(url.includes('rpc/')) return json(null);
    return json([{...record,slug:'public-link'}]);
  });
  const visitShared=req('GET',null,{slug:'public-link'});
  visitShared.headers.host='shared.example.com';
  const outShared=response();
  await redirect(visitShared,outShared);
  assert.equal(outShared.code,307);
  // Shared domain queries links without user_id filter
  assert.ok(calls.some(c=>c.url.includes('links?slug=eq.public-link') && !c.url.includes('user_id=eq.')));
  delete process.env.OWNER_USER_ID;
});

test('shared current and historical domains override private routing; unrelated hosts are denied',async()=>{
 const {domainOwner}=await import('../lib/db.js');
 globalThis.fetch=async url=>json(String(url).includes('app_settings')?[{value:'current.example'}]:String(url).includes('shared_domains')?(String(url).includes('old.example')?[{domain:'old.example'}]:[]):[{user_id:'private-user'}]);
 assert.equal(await domainOwner('current.example'),null);
 assert.equal(await domainOwner('old.example'),null);
 assert.equal(await domainOwner('private.example'),'private-user');
 globalThis.fetch=async()=>json([]);assert.equal(await domainOwner('unknown.example'),false);
});
test('owner private-domain registration is recorded before provider allocation and rejects other owners',async()=>{
 process.env.OWNER_USER_ID='owner';process.env.VERCEL_DOMAINS_TOKEN='test-secret';
 const request=req('POST',{action:'add',domain:'private.example'});request.headers.authorization='Bearer owner.jwt.signature';
 mock((url,options)=>{
  if(url.includes('/auth/v1/user'))return json({id:'owner'});
  if(url.includes('app_settings'))return json([{value:'shared.example'}]);
  if(url.includes('user_domains'))return json(options.method==='POST'?[JSON.parse(options.body)]:[]);
  if(url.includes('/domains?'))return json({domains:[]});
  if(url.includes('/config'))return json({misconfigured:true,recommendedCNAME:[{value:'actual.target.example'}]});
  return json({name:'private.example',apexName:'example',verified:false});
 });
 const out=response();await domains(request,out);assert.equal(out.code,200);
 const registration=calls.findIndex(c=>c.url.includes('/rest/v1/user_domains')&&c.options.method==='POST');
 const provider=calls.findIndex(c=>c.url.includes('api.vercel.com')&&c.options.method==='POST');
 assert.ok(registration>=0&&registration<provider);assert.equal(JSON.parse(calls[registration].options.body).user_id,'owner');
 mock(url=>json(url.includes('/auth/v1/user')?{id:'owner'}:url.includes('app_settings')?[{value:'shared.example'}]:[{user_id:'other-user'}]));
 const denied=response();await domains(request,denied);assert.equal(denied.code,404);
 delete process.env.OWNER_USER_ID;
});
test('changing shared default retains prior host through atomic registry operation',async()=>{
 const {createDomainHandler}=await import('../api/domains.js');
 const handler=createDomainHandler({verify:async()=>true});process.env.OWNER_USER_ID='owner';process.env.VERCEL_DOMAINS_TOKEN='test-secret';
 const request=req('POST',{action:'activate',domain:'next.example',scope:'shared'});request.headers.authorization='Bearer owner.jwt.signature';
 mock((url,options)=>{
  if(url.includes('/auth/v1/user'))return json({id:'owner'});
  if(url.includes('app_settings'))return json([{value:'old.example'}]);
  if(url.includes('user_domains'))return json([]);
  if(url.includes('/config'))return json({misconfigured:false});
  if(url.includes('/rpc/set_shared_domain'))return json(null);
  return json({name:'next.example',verified:true});
 });
 const out=response();await handler(request,out);assert.equal(out.code,200);assert.equal(out.body.sharedDomain,'next.example');
 const atomic=calls.find(c=>c.url.includes('/rpc/set_shared_domain'));assert.deepEqual(JSON.parse(atomic.options.body),{p_domain:'next.example'});
 const reset=response();await handler(req('DELETE',null,{scope:'shared'}),reset);assert.equal(reset.code,409);
 delete process.env.OWNER_USER_ID;
});
test('personal reset returns shared default and pending DNS cannot change active domain',async()=>{
 mock(url=>json(url.includes('/auth/v1/user')?{id:'user-a'}:url.includes('app_settings')?[{value:'shared.example'}]:[]));
 const request=req('DELETE');request.headers.authorization='Bearer user.jwt.signature';const out=response();await domains(request,out);
 assert.equal(out.code,200);assert.equal(out.body.customDomain,'shared.example');
 const denied=response();await domains({...request,method:'POST',body:{domain:'shared.example'}},denied);assert.equal(denied.code,403);
});
test('editing link ignores attempts to rewrite its published domain; creating rejects foreign domain',async()=>{
 mock((url,options)=>json(options.method==='PATCH'?[{...JSON.parse(options.body),short_domain:'original.example'}]:[]));
 const out=response();await links(req('PATCH',{...record,short_domain:'attacker.example'}),out);assert.equal(out.code,200);assert.equal(out.body.link.short_domain,'original.example');assert.ok(!Object.hasOwn(JSON.parse(calls[0].options.body),'short_domain'));
 globalThis.fetch=async url=>json(String(url).includes('/auth/v1/user')?{id:'user-a'}:String(url).includes('app_settings')?[{value:'shared.example'}]:String(url).includes('user_domains')?[{user_id:'other-user'}]:[]);
 const request=req('POST',{...record,short_domain:'other.example'});request.headers.authorization='Bearer user.jwt.signature';const denied=response();await links(request,denied);assert.equal(denied.code,403);
});
test('removing a domain referenced by a published link is rejected before provider deletion',async()=>{
 mock(url=>json(url.includes('app_settings')?[{value:'shared.example'}]:url.includes('links?')?[{id:'published'}]:[]));
 const out=response();await domains(req('DELETE',null,{domain:'keep.example'}),out);assert.equal(out.code,409);assert.ok(!calls.some(c=>c.url.includes('api.vercel.com')&&c.options.method==='DELETE'));
});
test('failed DNS recheck never revokes previously verified domain ownership',async()=>{
 process.env.VERCEL_DOMAINS_TOKEN='test-secret';
 mock(url=>json(url.includes('/auth/v1/user')?{id:'user-a'}:url.includes('app_settings')?[{value:'shared.example'}]:url.includes('user_domains')?[{user_id:'user-a',verified:true}]:url.includes('/config')?{misconfigured:true}:{name:'private.example',verified:true}));
 const request=req('POST',{action:'check',domain:'private.example'});request.headers.authorization='Bearer user.jwt.signature';const out=response();await domains(request,out);
 assert.equal(out.code,200);assert.equal(out.body.domain.httpsReady,false);assert.ok(!calls.some(c=>c.url.includes('user_domains')&&c.options.method==='PATCH'));
});
test('Google login canonicalizes origin before PKCE and uses canonical callback and session landing',async()=>{
 const priorOrigin=process.env.AUTH_SITE_URL,priorGoogle=process.env.AUTH_GOOGLE_ENABLED;
 process.env.AUTH_SITE_URL='https://rigeel.id';process.env.AUTH_GOOGLE_ENABLED='true';
 try{
  const old=req('GET',null,{action:'google'});old.headers.host='autoshort-alpha.vercel.app';const moved=response();await auth(old,moved);assert.equal(moved.code,302);assert.equal(moved.headers.location,'https://rigeel.id/api/auth?action=google');assert.equal(moved.headers['set-cookie'],undefined);
  const canonical=req('GET',null,{action:'google'});canonical.headers.host='rigeel.id';const start=response();await auth(canonical,start);assert.equal(start.code,302);const location=new URL(start.headers.location);assert.equal(location.searchParams.get('redirect_to'),'https://rigeel.id/api/auth?action=callback');assert.ok(location.searchParams.get('code_challenge'));assert.match(start.headers['set-cookie'].join(';'),/HttpOnly/);
  mock(()=>json({access_token:'test-access',refresh_token:'test-refresh',user:{id:'test-user'},expires_in:3600}));
  const callback=req('GET',null,{action:'callback',code:'test-code'});callback.headers.host='rigeel.id';callback.headers.cookie='as_pkce=test-verifier';const complete=response();await auth(callback,complete);assert.equal(complete.headers.location,'https://rigeel.id/#home');assert.match(complete.headers['set-cookie'].join(';'),/as_access=/);
 }finally{if(priorOrigin===undefined)delete process.env.AUTH_SITE_URL;else process.env.AUTH_SITE_URL=priorOrigin;if(priorGoogle===undefined)delete process.env.AUTH_GOOGLE_ENABLED;else process.env.AUTH_GOOGLE_ENABLED=priorGoogle;}
});

function mailReq(method='GET',body,query={}){const request=req(method,body,query);request.headers.authorization='Bearer user.jwt.signature';return request;}
test('mailbox API requires individual user auth and never falls back to shared operator access',async()=>{
 process.env.RESEND_API_KEY='test-resend-secret';mock(()=>json([]));const denied=response();await mail(req(),denied);assert.equal(denied.code,401);assert.equal(calls.length,0);
 mock(url=>json(url.includes('/auth/v1/user')?{id:'user-a'}:[]));const off=response();delete process.env.RESEND_API_KEY;await mail(mailReq(),off);assert.equal(off.body.configured,false);assert.equal(off.body.userId,'user-a');assert.ok(!calls.some(c=>c.url.includes('/rest/v1/email_')));
});
test('mail overview is tenant scoped and omits provider identifiers and server credentials',async()=>{
 process.env.RESEND_API_KEY='test-resend-secret';mock(url=>json(url.includes('/auth/v1/user')?{id:'user-a'}:url.includes('email_mailboxes')?[{id:'10000000-0000-4000-8000-000000000001',address:'admin@own.example',display_name:'Owner',provider_id:'private-provider-id'}]:[]));const out=response();await mail(mailReq(),out);assert.equal(out.code,200);assert.equal(out.body.mailboxes[0].ready,true);assert.ok(!JSON.stringify(out.body).includes('provider-id'));assert.ok(!JSON.stringify(out.body).includes('test-resend-secret'));assert.ok(calls.filter(c=>c.url.includes('/rest/v1/')).every(c=>c.url.includes('user_id=eq.user-a')));
});
test('foreign mailbox/domain IDs are denied before any email-provider request',async()=>{
 process.env.RESEND_API_KEY='test-resend-secret';mock(url=>json(url.includes('/auth/v1/user')?{id:'user-a'}:[]));for(const input of [{action:'thread',mailbox_id:'10000000-0000-4000-8000-000000000002',thread_id:'foreign'},{action:'domain-details',id:'20000000-0000-4000-8000-000000000002'}]){const out=response();await mail(mailReq('GET',null,input),out);assert.equal(out.code,404);}assert.ok(!calls.some(c=>c.url.includes('api.resend.com')));
});
test('email DNS readiness requires verified sending and receiving records and detects CNAME conflicts',async()=>{
 process.env.RESEND_API_KEY='test-resend-secret';const row={id:'20000000-0000-4000-8000-000000000001',user_id:'user-a',domain:'own.example',provider_id:'resend-domain'};const data={name:'own.example',status:'verified',capabilities:{sending:'enabled',receiving:'enabled'},records:[{type:'TXT',record:'DKIM',name:'resend._domainkey',value:'actual-key',status:'verified',ttl:'Auto'},{type:'MX',record:'Receiving',name:'@',value:'actual-mx',priority:10,status:'pending',ttl:'Auto'}]};mock(url=>json(url.includes('api.resend.com')?data:[]));let state=await refreshMailDomain(row,{lookup:async()=>[],mxLookup:async()=>[{exchange:'actual-mx'}]});assert.equal(state.sendingReady,true);assert.equal(state.receivingReady,false);data.records[1].status='verified';state=await refreshMailDomain(row,{lookup:async()=>['shortlink.cname.example'],mxLookup:async()=>[{exchange:'actual-mx'}]});assert.equal(state.receivingReady,false);assert.equal(state.cnameConflict,true);state=await refreshMailDomain(row,{lookup:async()=>[],mxLookup:async()=>[{exchange:'actual-mx'}]});assert.equal(state.receivingReady,true);assert.equal(state.records[1].value,'actual-mx');
});
test('mailbox creation cannot bypass a pending domain with a forged ready flag',async()=>{
 process.env.RESEND_API_KEY='test-resend-secret';mock(url=>json(url.includes('/auth/v1/user')?{id:'user-a'}:[{id:'20000000-0000-4000-8000-000000000001',user_id:'user-a'}]));const handler=createMailHandler({refreshDomain:async()=>({sendingReady:false,receivingReady:false})});const out=response();await handler(mailReq('POST',{action:'mailbox-create',domain_id:'20000000-0000-4000-8000-000000000001',local_part:'admin',verified:true}),out);assert.equal(out.code,422);assert.ok(!calls.some(c=>c.url.includes('api.resend.com')));
});
test('mail sending uses the owned inbox, ignores forged From, and supplies stable idempotency keys',async()=>{
 process.env.RESEND_API_KEY='test-resend-secret';const requestId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';mock((url,options)=>{
  if(url.includes('/auth/v1/user'))return json({id:'user-a'});
  if(url.includes('email_mailboxes'))return json([{id:'10000000-0000-4000-8000-000000000001',user_id:'user-a',provider_id:'own-inbox',address:'admin@own.example',domain_id:'20000000-0000-4000-8000-000000000001'}]);
  if(url.includes('email_domains'))return json([{id:'20000000-0000-4000-8000-000000000001',user_id:'user-a',domain:'own.example',provider_id:'own-provider-domain'}]);
  if(url.includes('reserve_email_send'))return json({state:'pending'});
  if(url.endsWith('/inboxes/own-inbox'))return json({id:'own-inbox',email_address:'admin@own.example'});
  if(url.endsWith('/drafts'))return json({id:'draft-a'});
  if(url.endsWith('/send'))return json({id:'message-a'});
  return json([]);
 });
 const handler=createMailHandler({refreshDomain:async()=>({sendingReady:true,receivingReady:true})});const out=response();await handler(mailReq('POST',{action:'send',mailbox_id:'10000000-0000-4000-8000-000000000001',request_id:requestId,to:'recipient@example.com',subject:'Hello',text:'Body',from:'victim@example.com'}),out);assert.equal(out.code,200);assert.equal(out.body.accepted,true);
 const draft=calls.find(c=>c.url.endsWith('/drafts'));assert.ok(draft.url.includes('/inboxes/own-inbox/'));assert.equal(JSON.parse(draft.options.body).from,undefined);assert.equal(draft.options.headers['Idempotency-Key'],'draft/'+requestId);assert.equal(calls.find(c=>c.url.endsWith('/send')).options.headers['Idempotency-Key'],'send/'+requestId);
});
test('mail sending rejects header injection and safely returns an already accepted result',async()=>{
 process.env.RESEND_API_KEY='test-resend-secret';mock(url=>json(url.includes('/auth/v1/user')?{id:'user-a'}:url.includes('email_mailboxes')?[{id:'10000000-0000-4000-8000-000000000001',provider_id:'own-inbox',address:'admin@own.example',domain_id:'20000000-0000-4000-8000-000000000001'}]:url.includes('reserve_email_send')?{state:'accepted'}:[]));const payload={action:'send',mailbox_id:'10000000-0000-4000-8000-000000000001',request_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',to:'to@example.com',subject:'Hello\r\nBcc: victim@example.com',text:'Body'};const rejected=response();await mail(mailReq('POST',payload),rejected);assert.equal(rejected.code,400);payload.subject='Hello';const accepted=response();await mail(mailReq('POST',payload),accepted);assert.equal(accepted.body.accepted,true);assert.ok(!calls.some(c=>c.url.includes('api.resend.com')));
});
test('untrusted email HTML is returned as plain text without executable markup',()=>{
 const result=plainMessage({id:'message',direction:'inbound',html:'<script>alert(1)</script><p>Hello &lt;img src=x onerror=alert(2)&gt;</p>',attachments:[]});assert.ok(!('html' in result));assert.ok(!result.text.includes('<script>'));assert.match(result.text,/Hello/);
});

test('mail domain cannot receive when public MX still routes to another provider or is mixed',async()=>{
 process.env.RESEND_API_KEY='test-resend-secret';const row={id:'domain',user_id:'user-a',domain:'own.example',provider_id:'remote-domain'};
 mock(url=>json(url.includes('api.resend.com')?{name:'own.example',capabilities:{sending:'enabled',receiving:'enabled'},records:[{type:'TXT',record:'DKIM',name:'resend._domainkey',value:'key',status:'verified'},{type:'MX',record:'Receiving',name:'@',value:'inbound.provider.example.',status:'verified',priority:10}]}:[]));
 let result=await refreshMailDomain(row,{lookup:async()=>[],mxLookup:async()=>[{exchange:'old-provider.example'}]});assert.equal(result.receivingReady,false);assert.equal(result.mxReady,false);
 result=await refreshMailDomain(row,{lookup:async()=>[],mxLookup:async()=>[{exchange:'inbound.provider.example.'},{exchange:'old-provider.example'}]});assert.equal(result.receivingReady,false);
 result=await refreshMailDomain(row,{lookup:async()=>[],mxLookup:async()=>[{exchange:'INBOUND.PROVIDER.EXAMPLE.'}]});assert.equal(result.receivingReady,true);
});
test('mailbox readiness checks real provider address rather than trusting the stored ID',async()=>{
 process.env.RESEND_API_KEY='test-resend-secret';const box={id:'10000000-0000-4000-8000-000000000001',user_id:'user-a',domain_id:'20000000-0000-4000-8000-000000000001',provider_id:'remote-box',address:'admin@own.example'};let mismatch=true;
 mock(url=>json(url.includes('/auth/v1/user')?{id:'user-a'}:url.includes('email_mailboxes')?[box]:url.includes('email_domains')?[{id:box.domain_id,domain:'own.example',user_id:'user-a',provider_id:'remote-domain'}]:{id:'remote-box',email_address:mismatch?'foreign@other.example':'admin@own.example',last_received:'2026-11-17T08:00:00Z'}));
 const handler=createMailHandler({refreshDomain:async()=>({sendingReady:true,receivingReady:true})});const out=response();await handler(mailReq('GET',null,{action:'mailbox-check',mailbox_id:box.id}),out);assert.equal(out.code,502);
 mismatch=false;const ready=response();await handler(mailReq('GET',null,{action:'mailbox-check',mailbox_id:box.id}),ready);assert.equal(ready.code,200);assert.equal(ready.body.mailbox.active,true);assert.equal(ready.body.mailbox.lastReceived,'2026-11-17T08:00:00Z');
});

test('email provider errors distinguish key validity, domain permissions and inbox access without leaking provider text',async()=>{
 process.env.RESEND_API_KEY='test-resend-secret';
 for(const [path,status,expected] of [['/domains?limit=100',401,/API key tidak valid/],['/domains?limit=100',403,/pengelolaan domain Resend ditolak/],['/domains/domain-id',404,/Domain email tidak ditemukan/],['/inboxes/inbox-id',403,/Akses Resend Inboxes ditolak/]]){
  mock(()=>json({message:'untrusted-provider-text-test-secret'},status));
  await assert.rejects(()=>provider(path),error=>{assert.equal(error.status,status===404?404:502);assert.match(error.message,expected);assert.ok(!error.message.includes('untrusted-provider-text'));assert.ok(!error.message.includes('test-resend-secret'));return true;});
 }
});

test('expired access refreshes into persistent device cookies without exposing credentials',async()=>{
 const request=req('GET',null,{action:'me'});delete request.headers.authorization;request.headers.cookie='as_access=expired.access.signature; as_refresh=device-refresh';
 mock(url=>url.endsWith('/user')?json({error_code:'bad_jwt'},401):json({user:{id:'user-a'},access_token:'new.access.signature',refresh_token:'new-device-refresh',expires_in:3600}));
 const out=response();await auth(request,out);assert.equal(out.code,200);assert.equal(out.body.user.id,'user-a');
 const cookie=out.headers['set-cookie'].find(c=>c.startsWith('as_refresh='));assert.match(cookie,new RegExp('Max-Age='+refreshCookieAge));assert.match(cookie,/HttpOnly; SameSite=Lax/);assert.ok(refreshCookieAge>=60*60*24*365);assert.ok(!JSON.stringify(out.body).includes('new-device-refresh'));
});
test('temporary refresh failures preserve persistent cookies instead of logging the device out',async()=>{
 for(const [status,code,expected] of [[429,'over_request_rate_limit',429],[503,'unexpected_failure',503],[503,'refresh_token_not_found',503],[400,'temporary_unknown_error',503],[401,'invalid_api_key',503]]){
  const request=req('GET',null,{action:'me'});delete request.headers.authorization;request.headers.cookie='as_refresh=preserve-device-refresh';
  mock(()=>json({error_code:code},status));const out=response();await auth(request,out);assert.equal(out.code,expected);assert.equal(out.headers['set-cookie'],undefined);
 }
});
test('revoked refresh sessions clear only the current browser cookies',async()=>{
 const request=req('GET',null,{action:'me'});delete request.headers.authorization;request.headers.cookie='as_refresh=revoked-device';mock(()=>json({error_code:'refresh_token_not_found'},400));
 const out=response();await auth(request,out);assert.equal(out.code,200);assert.equal(out.body.user,null);assert.equal(out.headers['set-cookie'].length,2);assert.ok(out.headers['set-cookie'].every(c=>c.includes('Max-Age=0')));
});
test('an incomplete refresh response never overwrites a recoverable device session',async()=>{
 const request=req('GET',null,{action:'me'});delete request.headers.authorization;request.headers.cookie='as_refresh=device-refresh';mock(()=>json({access_token:'new.access.signature',user:{id:'user-a'}}));
 const out=response();await auth(request,out);assert.equal(out.code,503);assert.equal(out.headers['set-cookie'],undefined);
});
test('two devices keep independent sessions and logging out one leaves the other active',async()=>{
 const sessions=new Map();let serial=0;
 mock((url,options)=>{
  if(url.includes('grant_type=password')){const id=++serial,access='device'+id+'.access.signature',refresh='refresh-device-'+id;sessions.set(access,{refresh,active:true});return json({user:{id:'same-user'},access_token:access,refresh_token:refresh,expires_in:3600});}
  const token=options?.headers?.Authorization?.replace('Bearer ','');
  if(url.endsWith('/user'))return sessions.get(token)?.active?json({id:'same-user'}):json({error_code:'bad_jwt'},401);
  if(url.includes('logout?scope=local')){sessions.get(token).active=false;return json({});}
  if(url.includes('grant_type=refresh_token')){const refresh=JSON.parse(options.body).refresh_token,entry=[...sessions.entries()].find(([,s])=>s.refresh===refresh&&s.active);return entry?json({user:{id:'same-user'},access_token:entry[0],refresh_token:refresh,expires_in:3600}):json({error_code:'refresh_token_not_found'},400);}
  throw new Error('Unexpected auth endpoint');
 });
 const login=async()=>{const out=response();await auth(req('POST',{email:'same@example.test',password:'correct-password'},{action:'login'}),out);assert.equal(out.code,200);return out.headers['set-cookie'].map(c=>c.split(';')[0]).join('; ');};
 const cookieA=await login(),cookieB=await login();assert.notEqual(cookieA,cookieB);
 const check=async cookie=>{const request=req('GET',null,{action:'me'});delete request.headers.authorization;request.headers.cookie=cookie;const out=response();await auth(request,out);return out;};
 assert.equal((await check(cookieA)).body.user.id,'same-user');assert.equal((await check(cookieB)).body.user.id,'same-user');
 const logout=req('POST',{}, {action:'logout'});delete logout.headers.authorization;logout.headers.cookie=cookieA;const out=response();await auth(logout,out);assert.equal(out.code,200);assert.ok(out.headers['set-cookie'].every(c=>c.includes('Max-Age=0')));
 assert.equal((await check(cookieA)).body.user,null);assert.equal((await check(cookieB)).body.user.id,'same-user');
 assert.ok(calls.filter(c=>c.url.includes('/logout')).every(c=>c.url.includes('scope=local')));
});

test('config reads the shared default once and keeps an unverified private domain inactive',async()=>{
 const request=req();request.headers.authorization='Bearer header.payload.signature';
 mock(url=>json(url.includes('/auth/v1/user')?{id:'user-a'}:url.includes('app_settings?')?[{value:'shared.example'}]:url.includes('user_settings?')?[{custom_domain:'pending.example'}]:[]));
 const out=response();await config(request,out);assert.equal(out.code,200);assert.equal(out.body.platformDomain,'shared.example');assert.equal(out.body.customDomain,'shared.example');
 assert.equal(calls.filter(c=>c.url.includes('app_settings?')).length,1);assert.ok(calls.some(c=>c.url.includes('user_domains?')&&c.url.includes('verified=eq.true')&&c.url.includes('user_id=eq.user-a')));
});
test('config preserves a verified personal default with user-scoped settings and no duplicate shared query',async()=>{
 const request=req();request.headers.authorization='Bearer header.payload.signature';
 mock(url=>json(url.includes('/auth/v1/user')?{id:'user-a'}:url.includes('app_settings?')?[{value:'shared.example'}]:url.includes('user_settings?')?[{custom_domain:'private.example'}]:[{domain:'private.example'}]));
 const out=response();await config(request,out);assert.equal(out.code,200);assert.equal(out.body.customDomain,'private.example');assert.equal(out.body.platformDomain,'shared.example');
 assert.equal(calls.filter(c=>c.url.includes('app_settings?')).length,1);assert.equal(calls.find(c=>c.url.includes('user_settings?')).options.headers.Authorization,'Bearer header.payload.signature');
});

test('static emergency links redirect without any database request; database outage returns friendly 503', async()=>{
 process.env.STATIC_LINKS=JSON.stringify({PromoVIP:'example.com/promo',bad:'javascript:alert(1)'});
 try{
  mock(()=>json({message:'exceed_egress_quota'},402));
  const out=response();await redirect(req('GET',null,{slug:'PromoVIP'}),out);
  assert.equal(out.code,307);assert.equal(out.headers.location,'https://example.com/promo');assert.equal(calls.length,0);
  const post=response();await redirect(req('POST',{},{slug:'PromoVIP'}),post);assert.equal(post.body.destination_url,'https://example.com/promo');assert.equal(calls.length,0);
  const lower=response();await redirect(req('GET',null,{slug:'promovip'}),lower);assert.equal(lower.code,503);assert.match(String(lower.body),/sementara tidak tersedia/);
  const unsafe=response();await redirect(req('GET',null,{slug:'bad'}),unsafe);assert.notEqual(unsafe.headers.location,'javascript:alert(1)');
 }finally{delete process.env.STATIC_LINKS;}
});

test('static emergency links serve OpenGraph preview to social bots and 307 to browsers without DB calls', async()=>{
 process.env.STATIC_LINKS=JSON.stringify({
  KONFIRMASI_DISINI:{url:'https://example.com/target',title:'Konfirmasi <Resmi>',description:'Cek sekarang',image:'/assets/brand/autoshort-logo.png'}
 });
 try{
  mock(()=>json({message:'exceed_egress_quota'},402));
  const browserRes=response();await redirect(req('GET',null,{slug:'KONFIRMASI_DISINI'}),browserRes);
  assert.equal(browserRes.code,307);assert.equal(browserRes.headers.location,'https://example.com/target');assert.equal(calls.length,0);
  const botReq=req('GET',null,{slug:'KONFIRMASI_DISINI'});botReq.headers['user-agent']='WhatsApp/2.23';botReq.headers.host='rigeel.id';
  const botRes=response();await redirect(botReq,botRes);
  assert.equal(botRes.code,200);assert.equal(calls.length,0);
  assert.match(botRes.body,/property="og:title" content="Konfirmasi &lt;Resmi&gt;"/);
  assert.match(botRes.body,/property="og:description" content="Cek sekarang"/);
  assert.match(botRes.body,/property="og:image" content="https:\/\/rigeel\.id\/assets\/brand\/autoshort-logo\.png"/);
 }finally{delete process.env.STATIC_LINKS;}
});

test('static links increment Upstash daily counter (skipping bots/HEAD) and today-stats requires key', async()=>{
 process.env.STATIC_LINKS=JSON.stringify({
  KONFIRMASI_DISINI:{url:'https://example.com/a',title:'LINK KONFIRMASI'},
  PERSYARATAN_RESMI:{url:'https://example.com/b',title:'BACA PERSYARATAN'}
 });
 process.env.UPSTASH_REDIS_REST_URL='https://redis.example';
 process.env.UPSTASH_REDIS_REST_TOKEN='redis-secret';
 process.env.STATS_KEY='rahasia-stats';
 try{
  mock((url, options)=>url.includes('redis.example/pipeline')
   ? json([{result:1},{result:1}])
   : json({message:'should not hit supabase'},402));
  const visit=response();await redirect(req('GET',null,{slug:'KONFIRMASI_DISINI'}),visit);
  assert.equal(visit.code,307);
  assert.equal(calls.length,1);
  assert.match(calls[0].url,/redis\.example\/pipeline$/);
  const pipeline=JSON.parse(calls[0].options.body);
  assert.equal(pipeline[0][0],'HINCRBY');assert.equal(pipeline[0][2],'KONFIRMASI_DISINI');assert.equal(pipeline[1][0],'EXPIRE');

  calls=[];
  const headRes=response();await redirect(req('HEAD',null,{slug:'KONFIRMASI_DISINI'}),headRes);
  assert.equal(headRes.code,307);assert.equal(calls.length,0);
  const botReq=req('GET',null,{slug:'KONFIRMASI_DISINI'});botReq.headers['user-agent']='WhatsApp/2.23';
  const botRes=response();await redirect(botReq,botRes);
  assert.equal(botRes.code,200);assert.equal(calls.length,0);

  const denied=response();await todayStats({method:'GET',query:{key:'salah'},headers:{host:'rigeel.id'}},denied);
  assert.equal(denied.code,401);

  calls=[];
  mock(()=>json([{result:['KONFIRMASI_DISINI','12']}]));
  const okJson=response();await todayStats({method:'GET',query:{key:'rahasia-stats',format:'json'},headers:{host:'rigeel.id'}},okJson);
  assert.equal(okJson.code,200);assert.equal(okJson.body.total,12);assert.equal(okJson.body.configured,true);
  assert.deepEqual(okJson.body.links.map(l=>[l.slug,l.clicks]),[['KONFIRMASI_DISINI',12],['PERSYARATAN_RESMI',0]]);

  const okHtml=response();await todayStats({method:'GET',query:{key:'rahasia-stats'},headers:{host:'rigeel.id'}},okHtml);
  assert.equal(okHtml.code,200);assert.match(okHtml.body,/Statistik Hari Ini/);assert.match(okHtml.body,/KONFIRMASI_DISINI/);
 }finally{
  delete process.env.STATIC_LINKS;delete process.env.UPSTASH_REDIS_REST_URL;delete process.env.UPSTASH_REDIS_REST_TOKEN;delete process.env.STATS_KEY;
 }
});
