import { chromium } from '@playwright/test';
import { existsSync } from 'node:fs';
import jsQR from 'jsqr';
import { PNG } from 'pngjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
const base = 'http://127.0.0.1:3100';
const server = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: '3100', SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', ADMIN_TOKEN: '' }, stdio: 'pipe' });
await new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('error', reject); server.once('exit', code => reject(new Error('Server exited: ' + code))); });
let browser;
const errors = [];
await mkdir('test-results', { recursive: true });
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined), args: ['--no-sandbox'], headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
  await context.route('https://example.com/**', route => route.fulfill({ contentType: 'text/html', body: '<h1>Destination reached</h1>' }));
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(base + '/#shortener');
  await page.locator('#storageNotice').filter({ hasText: 'Mode lokal' }).waitFor();
  await page.locator('#btnSkipToContent').focus();await page.keyboard.press('Enter');assert.equal(await page.evaluate(()=>document.activeElement.id),'viewShortener');
  assert.equal(await page.locator('#btnSaveSettingsDomain').isDisabled(),true);
  await page.evaluate(()=>document.fonts.ready);
  assert.equal(await page.evaluate(()=>document.fonts.check('900 16px "Font Awesome 6 Free"')),true);
  await page.click('#btnOpenCreateModal');await page.fill('#modalDestUrl','example.com/path');await page.fill('#modalSlug','Promo-TEST');
  assert.equal(await page.locator('#waPreviewTextLink').getAttribute('href'),base+'/Promo-TEST');
  await page.click('#btnSaveModalLink');
  await page.locator('#linkDetailsModal').waitFor({state:'visible'});
  assert.match(await page.locator('.link-summary-card').textContent(),/Promo-TEST/);
  assert.equal(await page.locator('#detailShortUrl').getAttribute('href'),base+'/Promo-TEST');
  await page.keyboard.press('Escape');assert.equal(await page.evaluate(()=>document.activeElement.classList.contains('link-summary-card')),true);
  assert.equal(await page.locator('.link-card button').count(),0);
  await page.click('#btnOpenCreateModal');await page.fill('#modalDestUrl','example.com/other');await page.fill('#modalSlug','Promo-TEST');await page.click('#btnSaveModalLink');
  await page.locator('.toast').filter({hasText:'sudah digunakan'}).waitFor();assert.equal(await page.locator('.link-card').count(),1);await page.keyboard.press('Escape');
  await page.locator('.link-card').focus();await page.keyboard.press('Enter');await page.click('.btn-edit-action');
  await page.fill('#modalOgTitle', 'Promo mobile & desktop');
  await page.click('.advanced-options summary');
  await page.fill('#modalPassword', ' 1234 '); await page.fill('#modalTags', 'bisnis, promo'); await page.fill('#utmSource','instagram');
  await page.setInputFiles('#modalFileInput', { name:'preview.png', mimeType:'image/png', buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j5FoAAAAASUVORK5CYII=','base64') });
  await page.waitForFunction(() => document.getElementById('modalOgImage').value.startsWith('data:image/png'));
  await page.click('#btnSaveModalLink'); await page.locator('#modalLink').waitFor({state:'hidden'});
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('autoshort_links'))[0]);
  assert.equal(new URL(saved.destination_url).searchParams.get('utm_source'),'instagram'); assert.equal(saved.tags.length,2);
  await page.click('#btnCloseLinkDetails');
  await page.fill('#searchInput','nonesuch'); assert.equal(await page.locator('.link-card').count(),0);
  await page.fill('#searchInput','bisnis'); assert.equal(await page.locator('.link-card').count(),1);
  for(const width of [320,390,768,1440]) {
    await page.setViewportSize({width,height:900});await page.locator('.link-card').click();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
    assert.match(await page.locator('#linkDetailsContent').textContent(),/Kedaluwarsa/);
    await page.screenshot({path:`test-results/link-details-${width}.png`,fullPage:true});
    await page.click('#btnCloseLinkDetails');
  }
  // Password gate and tracking only after successful unlock.
  const visitor = await context.newPage(); visitor.on('pageerror', e => errors.push(e.message));
  await visitor.goto(base + '/Promo-TEST?src=qr'); await visitor.locator('#stateProtected').waitFor({state:'visible'});
  await visitor.fill('#passwordInput','wrong'); await visitor.click('#btnSubmitPassword'); await visitor.locator('#passwordError').waitFor({state:'visible'});
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('autoshort_clicks') || '[]').length),0);
  await visitor.fill('#passwordInput',' 1234 '); await visitor.click('#btnSubmitPassword'); await visitor.waitForURL('https://example.com/**');
  assert.equal((await page.evaluate(() => JSON.parse(localStorage.getItem('autoshort_clicks'))))[0].is_qr,true);
  await visitor.close();
  await page.locator('.link-card').click();
  await page.click('.btn-pause-action'); await page.locator('.status-paused').waitFor();
  const paused = await context.newPage(); await paused.goto(base + '/Promo-TEST'); await paused.locator('#statePaused').waitFor({state:'visible'}); await paused.close();
  await page.click('.btn-pause-action'); await page.locator('.status-protected').waitFor();
  // QR output has the selected pixel dimensions and no CDN dependency.
  await page.click('.btn-qr-action'); await page.locator('#qrStudioBox canvas').waitFor();
  await page.selectOption('#qrResolution','2048');
  const downloadPromise = page.waitForEvent('download'); await page.click('#btnDownloadStudioQr'); const download=await downloadPromise;
  const png=await readFile(await download.path()); assert.equal(png.readUInt32BE(16),2048); assert.equal(png.readUInt32BE(20),2048);
  const decoded = PNG.sync.read(png);
  assert.equal(jsQR(new Uint8ClampedArray(decoded.data), decoded.width, decoded.height).data, base + '/Promo-TEST?src=qr');
  await page.selectOption('#qrResolution','512');
  await page.evaluate(() => document.getElementById('toastContainer').replaceChildren());
  // Every view must fit both desktop and phone widths, including a 320 px screen.
  for (const width of [1440,768,390,320]) {
    await page.setViewportSize({width,height:900});
    for (const view of ['home','analytics','shortener','qr-studio','activity','domains','settings']) {
      await page.goto(base + '/#' + view);
      await page.waitForTimeout(80);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
      assert.equal(overflow,false,`Horizontal overflow: ${view} at ${width}`);
      await page.screenshot({path:`test-results/${view}-${width}.png`,fullPage:true});
    }
  }
  await page.setViewportSize({width:390,height:844}); await page.goto(base + '/#shortener');
  for (const view of ['analytics','qr-studio','domains','shortener']) {
    await page.locator(`.mobile-nav-link[data-view="${view}"]`).click();
    await page.waitForFunction(view=>document.querySelector(`.mobile-nav-link[data-view="${view}"]`)?.getAttribute('aria-current')==='page',view);
    assert.equal(await page.locator(`.mobile-nav-link[data-view="${view}"]`).getAttribute('aria-current'),'page');
    assert.equal(await page.locator(view === 'domains' ? '#viewDomains' : view === 'shortener' ? '#viewShortener' : view === 'analytics' ? '#viewAnalytics' : '#viewQrStudio').isVisible(),true);
  }
  assert.equal(await page.locator('#viewSettings').isVisible(),false);
  await page.click('#btnMobileMenuToggle'); await page.locator('#menuBackdrop').waitFor({state:'visible'});
  assert.equal(await page.evaluate(()=>document.querySelector('.sid-main-wrapper').inert),true);
  assert.equal(await page.evaluate(()=>document.activeElement.id),'btnCloseSidebar');
  await page.locator('#btnThemeToggle').focus();await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(()=>document.activeElement.classList.contains('sid-brand-logo')),true);
  await page.keyboard.press('Shift+Tab');assert.equal(await page.evaluate(()=>document.activeElement.id),'btnThemeToggle');
  await page.click('#btnCloseSidebar');assert.equal(await page.evaluate(()=>document.activeElement.id),'btnMobileMenuToggle');
  assert.equal(await page.evaluate(()=>document.querySelector('#sidSidebar').inert),true);
  await page.click('#btnMobileMenuToggle'); await page.locator('#menuBackdrop').waitFor({state:'visible'});
  await page.click('#sidebarNavAnalytics .nav-link'); assert.equal(await page.locator('#menuBackdrop').isVisible(),false);
  async function chooseRange(target,start,end) {
    await target.click('#btnDateRangeDropdown');
    const [sy,sm]=start.split('-');await target.selectOption('#calYearSelect',sy);await target.selectOption('#calMonthSelect',String(Number(sm)-1));await target.click(`[data-date="${start}"]`);
    const [ey,em]=end.split('-');await target.selectOption('#calYearSelect',ey);await target.selectOption('#calMonthSelect',String(Number(em)-1));await target.click(`[data-date="${end}"]`);
  }
  assert.equal(await page.locator('#viewAnalytics .sid-metrics-row').count(),0);
  assert.equal(await page.locator('.cal-preset-btn, #calendarRangeHint').count(),0);
  for(let days=1;days<=7;days++){await chooseRange(page,'2026-01-10',`2026-01-${9+days}`);assert.equal(await page.locator('.chart-bar-column').count(),days<=2?days*24:days);}
  await chooseRange(page,'2026-01-10','2026-01-10');
  assert.equal(await page.locator('#chartDetailSelect, #chartSelectedDetail, .chart-detail-controls').count(),0);
  await page.locator('.perf-header h3').hover();
  assert.equal(await page.locator('#chartHoverDetail').isVisible(),false);
  await page.locator('.chart-bar-column').nth(14).click();assert.match(await page.locator('#chartHoverDetail').textContent(),/14:00/);
  await page.locator('.chart-bar-column').nth(9).click();assert.match(await page.locator('#chartHoverDetail').textContent(),/09:00/);
  await page.click('#btnDateRangeDropdown');assert.equal(await page.locator('#chartHoverDetail').isVisible(),false);await page.click('#btnDateRangeDropdown');
  const timeLabels=await page.locator('.bar-date-label').evaluateAll(labels=>labels.filter(label=>getComputedStyle(label).display!=='none').map(label=>label.textContent));assert.deepEqual(timeLabels,['05:00','11:00','17:00','23:00']);
  await chooseRange(page,'2026-01-10','2026-01-11');assert.equal(await page.locator('.chart-bar-column').count(),48);
  for(const width of [320,390,768,1440]){
    await page.setViewportSize({width,height:900});
    await page.locator('.chart-bar-column').last().click();
    const bubble=await page.locator('#chartHoverDetail').boundingBox();assert.ok(bubble.x>=0 && bubble.x+bubble.width<=width+1);
    await page.locator('.performance-table-card h3').click();assert.equal(await page.locator('#chartHoverDetail').isVisible(),false);
    assert.equal(await page.locator('.performance-table-card .table-responsive').evaluate(e=>e.scrollWidth>e.clientWidth+1),false);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);
    await page.screenshot({path:`test-results/analytics-hourly-${width}.png`,fullPage:true});
  }
  await page.setViewportSize({width:390,height:844});
  assert.ok(!(await page.locator('#dateRangeDisplayText').textContent()).includes('hari'));
  await page.click('#btnDateRangeDropdown');await page.selectOption('#calYearSelect','2026');await page.selectOption('#calMonthSelect','0');await page.click('[data-date="2026-01-10"]');
  assert.equal(await page.locator('[data-date="2026-01-17"]').isDisabled(),true);
  const picker=await page.locator('#calendarPopup').boundingBox();assert.ok(picker.width<=300 && picker.height<=350);
  await page.screenshot({path:'test-results/analytics-calendar-390.png',fullPage:true});
  await page.click('[data-date="2026-01-16"]');assert.equal(await page.locator('.chart-bar-column').count(),7);
  await chooseRange(page,'2026-02-02','2026-01-27');assert.equal(await page.locator('.chart-bar-column').count(),7);
  const dates=await page.evaluate(()=>{const end=new Date(),start=new Date();start.setDate(end.getDate()-6);const format=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');return [format(start),format(end)];});
  await chooseRange(page,...dates);

  await page.goto(base + '/#shortener'); await page.click('#btnOpenCreateModal'); await page.fill('#modalDestUrl','example.com'); await page.fill('#modalSlug','new-mobile');
  await page.screenshot({path:'test-results/modal-mobile.png'}); await page.keyboard.press('Escape'); assert.equal(await page.locator('#modalLink').isVisible(),false);
  await page.goto(base+'/#home');await page.waitForFunction(()=>document.body.dataset.view==='home');
  assert.equal(await page.locator('#homeTotalClicks').textContent(),'1');assert.equal(await page.locator('#homeQrClicks').textContent(),'1');assert.equal(await page.locator('.home-activity-item').count(),1);
  await page.goto(base+'/#analytics');
  const today=await page.evaluate(()=>{const d=new Date();return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');});
  await chooseRange(page,today,today);
  const hour=await page.evaluate(()=>new Date(JSON.parse(localStorage.getItem('autoshort_clicks'))[0].clicked_at).getHours());
  await page.locator('.chart-bar-column').nth(hour).click();assert.match(await page.locator('#chartHoverDetail').textContent(),/1 klik/);
  const perf=page.locator('.perf-link');await perf.click();await page.locator('#linkDetailsModal').waitFor({state:'visible'});await page.click('#btnCloseLinkDetails');
  assert.equal(await page.evaluate(()=>document.activeElement.classList.contains('perf-link')),true);
  await chooseRange(page,...dates);

  await page.goto(base + '/#analytics');
  await page.waitForFunction(()=>document.body.dataset.view==='analytics');
  assert.equal(await page.locator('#yAxisTop').textContent(),'2');
  assert.equal(await page.locator('#chartTotalLinks').textContent(),'1');assert.equal(await page.locator('#chartVisitors').textContent(),'1');assert.equal(await page.locator('#chartUniqueVisitors').textContent(),'1');
  await page.click('#btnDownloadCsv').catch(()=>{});
  // Backup and restore preserve data, and expiry blocks a visit without logging it.
  await page.goto(base + '/#settings');
  const backupPromise = page.waitForEvent('download'); await page.click('#btnExportJsonBackup'); const backupDownload = await backupPromise;
  const backup = await readFile(await backupDownload.path());
  page.on('dialog', dialog => dialog.accept());
  await page.click('#btnResetAllData');
  await page.setInputFiles('#inputImportBackup', { name:'backup.json',mimeType:'application/json',buffer:backup });
  await page.locator('.toast').filter({hasText:'Cadangan berhasil dipulihkan'}).waitFor();
  await page.goto(base + '/#shortener'); await page.locator('.link-card').click(); await page.click('.btn-edit-action');
  await page.fill('#modalExpires','2000-01-01T00:00'); await page.click('#btnSaveModalLink');
  await page.locator('.status-expired').waitFor();
  await page.click('#btnCloseLinkDetails');
  const expired = await context.newPage(); await expired.goto(base + '/Promo-TEST'); await expired.locator('#stateExpired').waitFor({state:'visible'}); await expired.close();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('autoshort_clicks')).length),1);
  // Theme persists across reload.
  await page.click('#btnMobileMenuToggle'); await page.click('#btnThemeToggle'); await page.reload(); assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');
  assert.deepEqual(errors,[]);
  console.log('PASS: user flows, mobile navigation, separate domain/settings views and 28 responsive views.');
  await page.screenshot({path:'test-results/analytics-dark-390.png',fullPage:true});
  await page.goto(base+'/#domains'); await page.screenshot({path:'test-results/domains-dark-390.png',fullPage:true});
  await page.setViewportSize({width:1440,height:1000}); await page.screenshot({path:'test-results/domains-dark-1440.png',fullPage:true});
  // Cloud mode uses API results, honors empty arrays, and never reports success after failed saves.
  const cloudContext = await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:'reduce'});
  let cloudLinks = []; let failSave = false; let cloudDomain = 'short.example'; let sharedDomain='short.example'; let domainFailure = false; let failLogin = false; let vercelConnected = true; let dnsReady = false; let attachedDomains = []; let mockUser={id:'user-a',email:'a@example.test',isOperator:true};
  await cloudContext.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/config') return route.fulfill({json:{configured:true,customDomain:cloudDomain,platformDomain:sharedDomain,user:mockUser,googleEnabled:true}});
    if(url.pathname==='/api/auth'){
      const action=url.searchParams.get('action');
      if(action==='logout'){mockUser=null;return route.fulfill({json:{success:true}});}
      if(action==='login'){
        if(failLogin)return route.fulfill({status:401,json:{error:'Email atau password salah.'}});
        mockUser={id:'user-a',email:'a@example.test',isOperator:true};return route.fulfill({json:{user:mockUser}});
      }
      return route.fulfill({json:{user:mockUser}});
    }
    if (url.pathname === '/api/domains') {
      const method=route.request().method();
      if(method==='GET'&&url.searchParams.has('domain'))return route.fulfill({json:{domain:{name:url.searchParams.get('domain'),dnsZone:'pending.example',verified:dnsReady,misconfigured:!dnsReady,dns:[{type:'CNAME',name:'go',value:'target.vercel-dns.example',purpose:'routing'}]}}});
      if(method==='GET')return route.fulfill({json:{connected:vercelConnected,customDomain:cloudDomain,sharedDomain,canManageShared:mockUser?.isOperator,domains:attachedDomains}});
      if(method==='DELETE'&&url.searchParams.has('domain')){attachedDomains=attachedDomains.filter(d=>d.name!==url.searchParams.get('domain'));return route.fulfill({json:{removed:url.searchParams.get('domain')}});}
      const input=route.request().postDataJSON()||{};
      if(input.action==='add'||input.action==='check'){
        if(input.action==='add')attachedDomains.push({name:input.domain,verified:false});
        return route.fulfill({json:{domain:{name:input.domain,dnsZone:'pending.example',httpsReady:dnsReady,verified:dnsReady,misconfigured:!dnsReady,nameservers:['ns.provider.test'],dns:[{type:'CNAME',name:'go',value:'target.vercel-dns.example',purpose:'routing'},{type:'TXT',name:'_vercel.pending.example',value:'test-ownership-value',purpose:'ownership'}]}}});
      }
      if(input.scope==='shared'){const old=sharedDomain;sharedDomain=input.domain;if(cloudDomain===old)cloudDomain=sharedDomain;return route.fulfill({json:{sharedDomain,verified:true}});}
      if (domainFailure) return route.fulfill({status:422,json:{error:'DNS belum tersedia'}});
      cloudDomain = method === 'DELETE' ? sharedDomain : input.domain;
      return route.fulfill({json:{customDomain:cloudDomain,verified:true}});
    }
    if (failLogin && ['/api/links','/api/analytics'].includes(url.pathname)) return route.fulfill({status:401,json:{error:'Token admin diperlukan'}});
    if (url.pathname === '/api/analytics') return route.fulfill({json:{recentClicks:[]}});
    if (url.pathname === '/api/links') {
      if (route.request().method() === 'GET') return route.fulfill({json:{links:cloudLinks}});
      if (failSave) return route.fulfill({status:502,json:{error:'Database tidak tersedia'}});
      const input = route.request().postDataJSON() || {};
      const link = {...input,id:input.id||'cloud-one',created_at:new Date().toISOString(),clicks:0};
      if (route.request().method() === 'DELETE') cloudLinks=[];
      else cloudLinks=[link];
      return route.fulfill({json:{link,success:true}});
    }
    return route.continue();
  });
  const cloudPage=await cloudContext.newPage(); cloudPage.on('pageerror',e=>errors.push(e.message));
  await cloudPage.goto(base+'/#shortener'); await cloudPage.locator('#cloudStatusText').filter({hasText:'Cloud Terhubung'}).waitFor();
  await cloudPage.click('#btnOpenCreateModal');await cloudPage.fill('#modalDestUrl','example.com');await cloudPage.fill('#modalSlug','Cloud-PROMO');await cloudPage.click('#btnSaveModalLink');
  await cloudPage.locator('#linkDetailsModal').waitFor({state:'visible'});assert.equal(await cloudPage.locator('#detailShortUrl').getAttribute('href'),'https://short.example/Cloud-PROMO');
  assert.equal(await cloudPage.evaluate(()=>localStorage.getItem('autoshort_links')),null);
  failSave=true; await cloudPage.click('.btn-edit-action'); await cloudPage.fill('#modalOgTitle','Will fail'); await cloudPage.click('#btnSaveModalLink');
  await cloudPage.locator('.toast').filter({hasText:'Database tidak tersedia'}).waitFor(); assert.equal(await cloudPage.locator('#modalLink').isVisible(),true);
  await cloudPage.keyboard.press('Escape'); failSave=false;
  await cloudPage.locator('.link-card').click();
  cloudPage.on('dialog', d=>d.accept()); await cloudPage.click('.btn-delete-action'); await cloudPage.locator('.link-card').waitFor({state:'hidden'});
  await cloudPage.goto(base+'/#analytics'); await cloudPage.click('#btnRefreshAnalytics'); assert.equal(await cloudPage.locator('#tableLinksAnalyticsBody tr').count(),1);assert.match(await cloudPage.locator('#tableLinksAnalyticsBody').textContent(),/Belum ada/);
  await cloudPage.goto(base+'/#settings');
  assert.equal(await cloudPage.locator('#btnImportBackup').isDisabled(),true);
  assert.equal(await cloudPage.locator('#btnResetAllData').isDisabled(),true);
  await cloudPage.goto(base+'/#domains');
  assert.equal(await cloudPage.locator('#viewSettings').isVisible(),false);
  assert.equal(await cloudPage.locator('#inputVercelToken, #vercelConnectionPanel').count(),0);
  assert.equal(await cloudPage.locator('#btnSaveSettingsDomain').isDisabled(),true);
  await cloudPage.fill('#inputSettingsDomain','go.pending.example');await cloudPage.click('#btnAddDomain');
  await cloudPage.locator('#domainList').filter({hasText:'go.pending.example'}).waitFor();
  await cloudPage.locator('#domainDetails').filter({hasText:'target.vercel-dns.example'}).waitFor();
  assert.equal(await cloudPage.locator('#domainDetails .dns-host-cell textarea').nth(1).inputValue(),'_vercel');
  assert.equal(await cloudPage.locator('#domainDetails').getByRole('button',{name:'Salin Nama',exact:true}).count(),2);
  assert.equal(await cloudPage.locator('#domainDetails').getByRole('button',{name:'Jadikan Domain Utama',exact:true}).count(),0);
  await cloudPage.locator('.domain-dns-help summary').click();assert.match(await cloudPage.locator('.domain-dns-help').textContent(),/DNS only/);
  await cloudPage.locator('#domainList').getByRole('button',{name:'Periksa DNS & HTTPS',exact:true}).click();
  await cloudPage.locator('#domainDetails').filter({hasText:'Verifikasi kepemilikan diperlukan'}).waitFor();
  assert.equal(await cloudPage.locator('#emailDomainPanel').isVisible(),false);
  for(const width of [320,390,768,1440]){await cloudPage.setViewportSize({width,height:1000});for(const theme of ['light','dark']){await cloudPage.evaluate(t=>document.documentElement.dataset.theme=t,theme);assert.equal(await cloudPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'Shortlink DNS overflow '+width);await cloudPage.evaluate(()=>{document.activeElement?.blur();window.scrollTo(0,0);});await cloudPage.screenshot({path:`test-results/shortlink-dns-${width}-${theme}.png`,fullPage:true,animations:'disabled'});}}
  await cloudPage.locator('#domainList').getByRole('button',{name:'Lepas Domain'}).click();
  await cloudPage.locator('#domainList .domain-item').waitFor({state:'hidden'});
  for(const width of [320,390,768,1440]){await cloudPage.setViewportSize({width,height:1000});assert.equal(await cloudPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'Domain settings overflow '+width);}
  // Pending DNS cannot activate; successful readiness is required before activation.
  assert.equal(await cloudPage.locator('#btnSaveSettingsDomain').isDisabled(),true);
  dnsReady=true;await cloudPage.fill('#inputSettingsDomain','go.example.com');await cloudPage.click('#btnAddDomain');
  await cloudPage.locator('#domainDetails').getByRole('button',{name:'Periksa DNS & HTTPS',exact:true}).click();
  await cloudPage.waitForFunction(()=>!document.getElementById('btnSaveSettingsDomain').disabled);
  domainFailure=true;await cloudPage.click('#btnSaveSettingsDomain');await cloudPage.locator('#domainStatus').filter({hasText:'DNS belum tersedia'}).waitFor();
  assert.equal(await cloudPage.locator('#topDomainText').textContent(),'short.example');
  domainFailure=false;await cloudPage.click('#btnSaveSettingsDomain');
  await cloudPage.locator('#domainStatus').filter({hasText:'Aktif: go.example.com'}).waitFor();
  await cloudPage.reload();await cloudPage.locator('#topDomainText').filter({hasText:'go.example.com'}).waitFor();
  // Create on a personal domain, then reset to shared default. Existing address and QR stay personal.
  await cloudPage.goto(base+'/#shortener');await cloudPage.click('#btnOpenCreateModal');await cloudPage.fill('#modalDestUrl','example.com');await cloudPage.fill('#modalSlug','KeepDomain');await cloudPage.click('#btnSaveModalLink');
  await cloudPage.locator('#detailShortUrl').filter({hasText:'go.example.com/KeepDomain'}).waitFor();await cloudPage.keyboard.press('Escape');
  await cloudPage.goto(base+'/#domains');await cloudPage.click('#btnResetSettingsDomain');await cloudPage.locator('#topDomainText').filter({hasText:'short.example'}).waitFor();
  await cloudPage.goto(base+'/#shortener');assert.match(await cloudPage.locator('.link-card').textContent(),/go.example.com\/KeepDomain/);
  await cloudPage.locator('.link-card').click();assert.equal(await cloudPage.locator('#detailShortUrl').getAttribute('href'),'https://go.example.com/KeepDomain');await cloudPage.click('[data-action="qr"]');assert.match(await cloudPage.locator('#qrStudioUrlText').textContent(),/go.example.com/);
  await cloudPage.goto(base+'/#domains');await cloudPage.fill('#inputSettingsDomain','next-shared.example');await cloudPage.click('#btnAddDomain');await cloudPage.locator('#domainDetails').getByRole('button',{name:'Periksa DNS & HTTPS',exact:true}).click();await cloudPage.locator('#domainDetails').getByRole('button',{name:'Jadikan Default AutoShort',exact:true}).click();await cloudPage.locator('#topDomainText').filter({hasText:'next-shared.example'}).waitFor();assert.equal(await cloudPage.locator('#btnSaveSettingsDomain').isDisabled(),true);
  await cloudPage.goto(base+'/#shortener');assert.match(await cloudPage.locator('.link-card').textContent(),/go.example.com\/KeepDomain/);
  await cloudPage.goto(base+'/#settings');
  assert.equal(await cloudPage.locator('#viewDomains').isVisible(),false);
  await cloudPage.goto(base+'/#login');
  const passwordToggle=cloudPage.locator('[data-toggle-password="authPasswordInput"]');
  await cloudPage.fill('#authPasswordInput','visibility-test');
  await passwordToggle.click();assert.equal(await cloudPage.locator('#authPasswordInput').getAttribute('type'),'text');assert.equal(await passwordToggle.getAttribute('aria-pressed'),'true');assert.equal(await cloudPage.locator('#authPasswordInput').inputValue(),'visibility-test');
  await passwordToggle.focus();await cloudPage.keyboard.press('Enter');assert.equal(await cloudPage.locator('#authPasswordInput').getAttribute('type'),'password');assert.equal(await passwordToggle.getAttribute('aria-label'),'Tampilkan password');
  await cloudPage.goto(base+'/#signup');await cloudPage.fill('#authConfirmInput','confirmation-test');await cloudPage.locator('[data-toggle-password="authConfirmInput"]').click();assert.equal(await cloudPage.locator('#authConfirmInput').getAttribute('type'),'text');assert.equal(await cloudPage.locator('#authPasswordInput').getAttribute('type'),'password');
  await passwordToggle.click();
  await cloudPage.goto(base+'/#login');assert.equal(await cloudPage.locator('#authConfirmInput').getAttribute('type'),'password');assert.equal(await cloudPage.locator('#authPasswordInput').getAttribute('type'),'password');
  for(const width of [320,390,768,1440]){await cloudPage.setViewportSize({width,height:1000});assert.equal(await cloudPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'Password field overflow '+width);const box=await passwordToggle.boundingBox();assert.ok(box.width>=44&&box.height>=44);}
  failLogin=true;await cloudPage.fill('#authEmailInput','a@example.test');await cloudPage.fill('#authPasswordInput','wrong-password');await cloudPage.click('#btnAuthSubmit');await cloudPage.locator('#authMessage').filter({hasText:'Email atau password salah'}).waitFor();
  failLogin=false;await cloudPage.fill('#authPasswordInput','correct-password');await cloudPage.click('#btnAuthSubmit');await cloudPage.waitForFunction(()=>document.body.dataset.view==='home');
  assert.equal(await cloudPage.locator('#authPasswordInput').inputValue(),'');assert.equal(await cloudPage.locator('#authPasswordInput').getAttribute('type'),'password');
  await cloudPage.goto(base+'/#settings');await cloudPage.click('#btnLogoutAdmin');await cloudPage.locator('#viewAuth').waitFor({state:'visible'});
  assert.equal(await cloudPage.evaluate(()=>sessionStorage.getItem('autoshort_admin_token')),null);assert.equal(await cloudPage.locator('#homeTotalLinks').textContent(),'—');
  assert.deepEqual(errors,[]);
  console.log('PASS: domain save/failure/reset/persistence, admin login/logout, cloud backup restrictions.');
  console.log('PASS: cloud CRUD, empty synchronization, isolated local data, and save failure handling.');
  const signedOut=await browser.newContext({viewport:{width:390,height:844}});
  await signedOut.route('**/api/**',route=>new URL(route.request().url()).pathname==='/api/config'?route.fulfill({json:{configured:true,customDomain:''}}):route.fulfill({status:401,json:{error:'Token admin diperlukan'}}));
  const signedOutPage=await signedOut.newPage();await signedOutPage.goto(base);
  await signedOutPage.locator('#viewAuth').waitFor({state:'visible'});
  assert.equal(await signedOutPage.locator('.sid-sidebar').isVisible(),false);
  assert.equal(await signedOutPage.locator('#btnOpenCreateModal').isDisabled(),true);
  assert.equal(await signedOutPage.locator('#homeTotalLinks').textContent(),'—');
  assert.equal(await signedOutPage.locator('#btnHomeCreate').isDisabled(),true);
  assert.match(await signedOutPage.locator('#homeRecentLinks').textContent(),/Masuk akun/);
  await signedOutPage.screenshot({path:'test-results/home-signed-out-390.png',fullPage:true});
  assert.equal(await signedOutPage.locator('#viewAuth').isVisible(),true);
  await signedOut.close();
  console.log('PASS: keyboard menu/focus handling, local icons, signed-out cloud state and default home page.');
  const listContext=await browser.newContext({viewport:{width:390,height:900},permissions:['clipboard-read','clipboard-write']});
  await listContext.addInitScript(()=>localStorage.getItem('autoshort_links') || localStorage.setItem('autoshort_links',JSON.stringify([1,2,3].map(n=>({id:'list-'+n,slug:'list-'+n,title:'Link '+n,destination_url:'https://example.com/private-target-'+n,tags:['detail-only-tag'],is_active:true,clicks:n,created_at:new Date().toISOString()})))));
  const listPage=await listContext.newPage();await listPage.goto(base+'/#shortener');await listPage.locator('.link-summary-card').nth(2).waitFor();
  for(const width of [320,390,768,1440]){
    await listPage.setViewportSize({width,height:900});
    const boxes=await listPage.locator('.link-summary-card').evaluateAll(cards=>cards.map(c=>{const r=c.getBoundingClientRect();return {x:r.x,y:r.y,bottom:r.bottom,width:r.width};}));
    assert.equal(boxes.length,3);assert.ok(boxes[1].y>=boxes[0].bottom&&boxes[2].y>=boxes[1].bottom);assert.equal(boxes[0].width,boxes[1].width);
    assert.ok(!(await listPage.locator('.link-summary-card').nth(1).textContent()).includes('private-target-2'));
    await listPage.locator('.link-summary-card').nth(1).click();assert.equal(await listPage.locator('#linkDetailsTitle').textContent(),'Link 2');assert.match(await listPage.locator('#linkDetailsContent').textContent(),/private-target-2/);
    await listPage.click('[data-action="copy"]');assert.equal(await listPage.evaluate(()=>navigator.clipboard.readText()),base+'/list-2');
    await listPage.locator('#linkDetailsModal').click({position:{x:5,y:5}});assert.equal(await listPage.locator('#linkDetailsModal').isVisible(),false);
  }
  await listPage.goto(base);await listPage.waitForFunction(()=>document.body.dataset.view==='home');
  assert.equal(await listPage.locator('#homeTotalLinks').textContent(),'3');assert.equal(await listPage.locator('#homeTotalClicks').textContent(),'6');assert.equal(await listPage.locator('#homeActiveLinks').textContent(),'3');assert.equal(await listPage.locator('#homeQrClicks').textContent(),'0');
  assert.equal(await listPage.locator('.home-recent-link').count(),3);assert.match(await listPage.locator('#homeRecentActivity').textContent(),/Belum ada kunjungan/);
  await listPage.locator('.home-recent-link').nth(1).click();await listPage.click('#btnCloseLinkDetails');assert.equal(await listPage.evaluate(()=>document.activeElement.classList.contains('home-recent-link')),true);
  await listPage.click('#btnHomeCreate');await listPage.locator('#modalLink').waitFor({state:'visible'});await listPage.keyboard.press('Escape');
  assert.equal(await listPage.evaluate(()=>document.activeElement.id),'btnHomeCreate');
  for(const width of [320,390,768,1440]){await listPage.setViewportSize({width,height:900});assert.equal(await listPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);await listPage.screenshot({path:`test-results/home-summary-${width}.png`,fullPage:true});}
  await listPage.evaluate(()=>{
    localStorage.setItem('autoshort_links',JSON.stringify(Array.from({length:7},(_,n)=>({id:'home-'+n,slug:'home-'+n,title:'Link '+n,destination_url:'https://example.com/'+n,clicks:n,created_at:new Date(Date.UTC(2026,0,n+1)).toISOString(),is_active:n!==2,password:n===1?'private':null,expires_at:n===3?'2000-01-01':null}))));
    localStorage.setItem('autoshort_clicks',JSON.stringify([{link_id:'home-0',slug:'old-visit',clicked_at:'2000-01-01T00:00:00Z',is_qr:true},{link_id:'home-6',slug:'recent-visit',clicked_at:new Date().toISOString(),is_qr:false}]));
  });
  await listPage.reload();await listPage.locator('.home-recent-link').nth(4).waitFor();
  assert.equal(await listPage.locator('#homeTotalClicks').textContent(),'21');assert.equal(await listPage.locator('#homeActiveLinks').textContent(),'5');assert.equal(await listPage.locator('#homeQrClicks').textContent(),'1');
  assert.deepEqual(await listPage.locator('.home-recent-link').evaluateAll(rows=>rows.map(row=>row.dataset.id)),['home-6','home-5','home-4','home-3','home-2']);
  assert.match(await listPage.locator('.home-activity-item').first().textContent(),/recent-visit/);
  await listPage.evaluate(()=>{localStorage.setItem('autoshort_theme','dark');});await listPage.reload();await listPage.screenshot({path:'test-results/home-dark-1440.png',fullPage:true});
  await listPage.setViewportSize({width:390,height:900});await listPage.screenshot({path:'test-results/home-dark-390.png',fullPage:true});
  await listPage.evaluate(()=>localStorage.setItem('autoshort_clicks',JSON.stringify([
    {id:'sum-1',link_id:'home-0',slug:'home-0',visitor_id:'same',clicked_at:new Date(2026,0,10,9,15).toISOString()},
    {id:'sum-2',link_id:'home-0',slug:'home-0',visitor_id:'same',clicked_at:new Date(2026,0,10,10,15).toISOString()},
    {id:'sum-3',link_id:'home-1',slug:'home-1',visitor_id:'other',clicked_at:new Date(2026,0,10,11,15).toISOString()},
    {id:'old',link_id:'home-0',slug:'home-0',visitor_id:'old',clicked_at:new Date(2025,0,1).toISOString()}
  ])));
  await listPage.reload();await listPage.goto(base+'/#analytics');await chooseRange(listPage,'2026-01-10','2026-01-10');
  assert.equal(await listPage.locator('#chartTotalLinks').textContent(),'7');assert.equal(await listPage.locator('#chartVisitors').textContent(),'3');assert.equal(await listPage.locator('#chartUniqueVisitors').textContent(),'2');
  await listPage.selectOption('#selectLinkFilter','home-0');assert.equal(await listPage.locator('#chartTotalLinks').textContent(),'1');assert.equal(await listPage.locator('#chartVisitors').textContent(),'2');assert.equal(await listPage.locator('#chartUniqueVisitors').textContent(),'1');
  await chooseRange(listPage,'2026-01-11','2026-01-11');assert.equal(await listPage.locator('#chartVisitors').textContent(),'0');assert.equal(await listPage.locator('#chartUniqueVisitors').textContent(),'0');
  for(const width of [320,390,768,1440]){await listPage.setViewportSize({width,height:900});assert.equal(await listPage.locator('.chart-summary').evaluate(e=>e.scrollWidth>e.clientWidth+1),false);await listPage.screenshot({path:`test-results/chart-summary-${width}.png`,fullPage:true});}
  console.log('PASS: chart summary follows date/link filters and deduplicates visitors across hours.');
  await listContext.close();console.log('PASS: stacked cards, detail isolation, copy URL, home totals, empty activity, home create action and focus restoration.');

  // A completed login must reveal the dashboard before slow configuration/data requests finish.
  const fastLoginContext=await browser.newContext({viewport:{width:390,height:900}});
  let fastUser=null,releaseLoginConfig,releaseLoginData,hostingRequests=0,loginConfigRequests=0;
  const loginConfigGate=new Promise(resolve=>{releaseLoginConfig=resolve;});
  const loginDataGate=new Promise(resolve=>{releaseLoginData=resolve;});
  await fastLoginContext.route('**/api/**',async route=>{
    const url=new URL(route.request().url());
    if(url.pathname==='/api/config'){loginConfigRequests++;if(fastUser)await loginConfigGate;return route.fulfill({json:{configured:true,user:fastUser,platformDomain:'shared.example',customDomain:fastUser?'private.example':''}});}
    if(url.pathname==='/api/auth'){fastUser={id:'fast-login-user',email:'fast@example.test',isOperator:false};return route.fulfill({json:{user:fastUser}});}
    if(url.pathname==='/api/links'){await loginDataGate;return route.fulfill({json:{links:[{id:'loaded-link',slug:'ReadyLink',destination_url:'https://example.com',short_domain:'private.example',clicks:4,is_active:true,created_at:new Date().toISOString()}]}});}
    if(url.pathname==='/api/analytics'){await loginDataGate;return route.fulfill({json:{recentClicks:[]}});}
    if(url.pathname==='/api/domains'){hostingRequests++;return route.fulfill({json:{connected:false,domains:[]}});}
    return route.continue();
  });
  const fastLoginPage=await fastLoginContext.newPage();fastLoginPage.on('pageerror',e=>errors.push(e.message));
  try{
    await fastLoginPage.goto(base+'/#login');await fastLoginPage.waitForFunction(()=>!document.getElementById('btnAuthSubmit').disabled);
    await fastLoginPage.fill('#authEmailInput','fast@example.test');await fastLoginPage.fill('#authPasswordInput','correct-password');await fastLoginPage.click('#btnAuthSubmit');
    await fastLoginPage.locator('#viewHome').waitFor({state:'visible'});
    assert.equal(await fastLoginPage.locator('#viewAuth').isVisible(),false);
    assert.equal(await fastLoginPage.locator('#homeTotalLinks').textContent(),'—');
    assert.equal(await fastLoginPage.locator('#btnHomeCreate').isDisabled(),true);
    releaseLoginConfig();await fastLoginPage.locator('#topDomainText').filter({hasText:'private.example'}).waitFor({state:'attached'});
    assert.equal(await fastLoginPage.locator('#homeTotalLinks').textContent(),'—');assert.equal(hostingRequests,0);
    releaseLoginData();await fastLoginPage.locator('#homeTotalLinks').filter({hasText:'1'}).waitFor();
    assert.equal(await fastLoginPage.locator('#homeTotalClicks').textContent(),'4');assert.equal(hostingRequests,0);assert.equal(loginConfigRequests,2);
    await fastLoginPage.goto(base+'/#domains');await fastLoginPage.locator('#vercelIntegrationStatus').filter({hasText:'Pemasangan domain belum tersedia'}).waitFor();assert.equal(hostingRequests,1);
  }finally{releaseLoginConfig();releaseLoginData();await fastLoginContext.close();}
  console.log('PASS: successful login opens home before delayed config/data, private defaults remain correct, and hosting is loaded only on the Domain page.');

  // Email DNS loads independently while the link/hosting synchronization is still pending.
  const slowContext=await browser.newContext({viewport:{width:390,height:900}});
  let releaseConfig,releaseLinks;
  const configGate=new Promise(resolve=>{releaseConfig=resolve;});
  const linksGate=new Promise(resolve=>{releaseLinks=resolve;});
  await slowContext.route('**/api/**',async route=>{
    const url=new URL(route.request().url());
    if(url.pathname==='/api/config'){await configGate;return route.fulfill({json:{configured:true,user:{id:'slow-user',email:'slow@example.test',isOperator:false},platformDomain:'short.example'}});}
    if(url.pathname==='/api/links'){await linksGate;return route.fulfill({json:{links:[]}});}
    if(url.pathname==='/api/analytics')return route.fulfill({json:{recentClicks:[]}});
    if(url.pathname==='/api/domains')return route.fulfill({status:502,json:{error:'Hosting belum dapat dihubungi'}});
    if(url.pathname==='/api/mail')return route.fulfill({json:{userId:'slow-user',...(url.searchParams.get('action')==='domain-details'?{domain:{id:'slow-domain',domain:'own.example',records:[{type:'MX',name:'@',value:'actual-provider-mx.example',priority:10,status:'pending',purpose:'Receiving'}]}}:{configured:true,domains:[{id:'slow-domain',domain:'own.example',sending_ready:false,receiving_ready:false}],mailboxes:[]})}});
    return route.continue();
  });
  const slowPage=await slowContext.newPage();slowPage.on('pageerror',e=>errors.push(e.message));
  try{
    await slowPage.goto(base+'/#email-domains');
    await slowPage.locator('#mailSetupNotice').filter({hasText:'Memuat sesi akun'}).waitFor();
    releaseConfig();
    await slowPage.locator('#mailDns .dns-value-cell textarea').filter({hasText:'actual-provider-mx.example'}).waitFor();
    assert.equal(await slowPage.locator('#mailAddDomain').isDisabled(),false);
    assert.ok(!(await slowPage.locator('#mailSetupNotice').textContent()).includes('Masuk untuk'));
  }finally{releaseConfig();releaseLinks();await slowContext.close();}
  console.log('PASS: email DNS resolves before link/hosting synchronization; loading is distinct from signed-out state.');

  const mailContext=await browser.newContext({viewport:{width:390,height:900},reducedMotion:'reduce'});
  let mailUser={id:'mail-user-a',email:'a@example.test',isOperator:false},mailOn=false,domainAdded=false,mailReady=false,boxCreated=false,sendFailure=true,loadOlder=false,newMail=false,domainDenied=true,wrongMailSession=false,failOverviewAfterAdd=false;
  const sentPayloads=[];
  await mailContext.route('**/api/**',async route=>{
    const url=new URL(route.request().url());const method=route.request().method();const payload=method==='POST'?route.request().postDataJSON():Object.fromEntries(url.searchParams);
    if(url.pathname==='/api/config')return route.fulfill({json:{configured:true,user:mailUser,platformDomain:'short.example',customDomain:'short.example',googleEnabled:true}});
    if(url.pathname==='/api/auth'){if(url.searchParams.get('action')==='logout')mailUser=null;return route.fulfill({json:{success:true,user:mailUser}});}
    if(url.pathname==='/api/links')return route.fulfill({json:{links:[]}});
    if(url.pathname==='/api/analytics')return route.fulfill({json:{recentClicks:[]}});
    if(url.pathname==='/api/domains')return route.fulfill({json:{connected:false,domains:[]}});
    if(url.pathname!=='/api/mail')return route.continue();
    const userId=mailUser?.id;const isA=userId==='mail-user-a';const domain={id:'mail-domain',domain:'own.example',sendingReady:mailReady,receivingReady:mailReady,cnameConflict:!mailReady,records:[{type:'TXT',name:'resend._domainkey',value:'provider-real-value-example',purpose:'DKIM',status:mailReady?'verified':'pending',ttl:'Auto'},{type:'MX',name:'@',value:'provider-mx-example',purpose:'Receiving',priority:10,status:mailReady?'verified':'pending',ttl:'Auto'}]};
    const action=payload.action||'overview';let data;
    if(action==='overview'&&domainAdded&&failOverviewAfterAdd){failOverviewAfterAdd=false;return route.fulfill({status:502,json:{error:'Daftar domain belum dapat dimuat ulang.'}});}
    if(action==='overview')data={configured:mailOn,domains:isA&&domainAdded?[{id:domain.id,domain:domain.domain,sending_ready:mailReady,receiving_ready:mailReady},...(mailReady?[{id:'mail-domain-2',domain:'second.example',sending_ready:true,receiving_ready:true},{id:'mail-pending',domain:'pending.example',sending_ready:true,receiving_ready:false}]:[])]:[],mailboxes:boxCreated?[{id:isA?'mail-box-a':'mail-box-b',address:isA?'admin@own.example':'admin@other.example',display_name:'Admin',ready:true}]:[],message:mailOn?'Inbox siap':'Layanan email belum aktif.'};
    else if(action==='domain-add'){if(wrongMailSession)return route.fulfill({json:{userId:'foreign-user',domain:{id:'foreign-domain',domain:'foreign.example',records:[{type:'TXT',name:'private',value:'foreign-record-secret'}]}}});if(domainDenied)return route.fulfill({status:502,json:{error:'Akses pengelolaan domain Resend ditolak. Pengelola perlu memasang API key Full access pada Secret RESEND_API_KEY lalu redeploy.'}});domainAdded=true;data={domain};}
    else if(action==='domain-details')data={domain};
    else if(action==='domain-check'){mailReady=true;data={domain:{...domain,sendingReady:true,receivingReady:true,cnameConflict:false,records:domain.records.map(record=>({...record,status:'verified'}))}};}
    else if(action==='mailbox-create'){boxCreated=true;data={mailbox:{id:'mail-box-a',address:'admin@own.example',ready:true}};}
    else if(action==='mailbox-check')data={mailbox:{id:payload.mailbox_id,address:isA?'admin@own.example':'admin@other.example',active:true,sendingReady:true,receivingReady:true,lastReceived:null}};
    else if(action==='threads')data={threads:isA?[...(newMail&&!payload.after?[{id:'new-arrival',subject:'Kode uji masuk',from:'outside@example.test',to:['admin@own.example'],read:false,received_at:'2026-11-17T08:05:00Z'}]:[]),{id:payload.after?'older':'thread-a',subject:payload.after?'Older A':'Private A',from:'sender@example.com',to:['admin@own.example'],read:false,received_at:'2026-11-17T08:00:00Z'}]:[],hasMore:isA&&!payload.after&&!loadOlder,next:isA&&!payload.after?'older':null};
    else if(action==='thread')data={messages:[{id:'message-a',direction:'inbound',from:'sender@example.com',replyTo:[],to:['admin@own.example'],subject:'Private A',text:'Secret A <img src=x onerror="window.emailXss=true">',attachments:[],receivedAt:'2026-11-17T08:00:00Z'}],hasMore:false};
    else if(action==='send'){sentPayloads.push(payload);if(sendFailure)return route.fulfill({status:502,json:{error:'Gagal sementara. Coba lagi.'}});data={accepted:true};loadOlder=true;}
    else data={success:true};
    return route.fulfill({json:{userId,...data}});
  });
  const mailPage=await mailContext.newPage();await mailPage.clock.install();mailPage.on('pageerror',e=>errors.push(e.message));await mailPage.goto(base+'/#mail');await mailPage.locator('#mailNotice').filter({hasText:'Layanan email belum aktif'}).waitFor();assert.equal(await mailPage.locator('#mailAddDomain').isDisabled(),true);
  mailOn=true;await mailPage.click('#mailRefresh');await mailPage.waitForFunction(()=>!document.getElementById('mailAddDomain').disabled);
  await mailPage.getByRole('link',{name:'Pengaturan domain email',exact:true}).click();
  await mailPage.locator('#emailDomainPanel').waitFor({state:'visible'});
  assert.equal(await mailPage.locator('#shortlinkDomainPanel').isVisible(),false);
  assert.equal(await mailPage.locator('#mailBoxForm').isVisible(),false);
  await mailPage.locator('#mailDnsGuide').waitFor({state:'visible'});
  assert.equal(await mailPage.locator('#mailDnsGuide').getByRole('link',{name:'Domainesia',exact:true}).getAttribute('href'),'https://my.domainesia.com/');
  assert.match(await mailPage.locator('#mailDnsGuide').textContent(),/Zone Editor/);
  await mailPage.fill('#mailDomainInput','');await mailPage.click('#mailAddDomain');
  await mailPage.locator('#mailSetupNotice').filter({hasText:'Isi nama domain email'}).waitFor();
  await mailPage.fill('#mailDomainInput','own.example');wrongMailSession=true;await mailPage.click('#mailAddDomain');
  await mailPage.locator('#mailSetupNotice').filter({hasText:'Sesi layanan email tidak sesuai'}).waitFor();
  assert.ok(!(await mailPage.locator('#mailDns').textContent()).includes('foreign-record-secret'));
  wrongMailSession=false;await mailPage.click('#mailAddDomain');
  await mailPage.locator('#mailSetupNotice').filter({hasText:'pengelolaan domain Resend ditolak'}).waitFor();
  assert.equal(await mailPage.locator('#mailDnsGuide').getAttribute('open'),'');
  assert.equal(await mailPage.locator('#mailDns .dns-record-row').count(),0);
  assert.equal(await mailPage.locator('#mailDns button').count(),0);
  assert.match(await mailPage.locator('#mailDns').textContent(),/Record DNS belum tersedia/);
  domainDenied=false;failOverviewAfterAdd=true;await mailPage.click('#mailAddDomain');
  await mailPage.locator('#mailSetupNotice').filter({hasText:'Daftar domain belum dapat dimuat ulang'}).waitFor();
  assert.equal(await mailPage.locator('#mailDns .dns-value-cell textarea').first().inputValue(),'provider-real-value-example');
  await mailPage.click('#mailAddDomain');await mailPage.locator('#mailSetupNotice').filter({hasText:'Record DNS untuk own.example berhasil dimuat'}).waitFor();await mailPage.locator('#mailDns').filter({hasText:'provider-real-value-example'}).waitFor();assert.equal(await mailPage.locator('#mailCreateBox').isDisabled(),true);assert.match(await mailPage.locator('#mailDns').textContent(),/CNAME/);
  await mailPage.locator('#mailDns').getByRole('button',{name:'Periksa DNS Email',exact:true}).click();await mailPage.waitForFunction(()=>!document.getElementById('mailCreateBox').disabled);
  const mxRow=mailPage.locator('#mailDns .dns-record-row').nth(1);
  assert.equal(await mxRow.locator('.dns-host-cell textarea').inputValue(),'@');
  assert.equal(await mxRow.locator('.dns-status').textContent(),'Siap');
  assert.equal(await mxRow.locator('.dns-priority-cell span').textContent(),'10');
  assert.equal(await mxRow.locator('.dns-value-cell textarea').inputValue(),'provider-mx-example');
  assert.equal(await mxRow.locator('.dns-value-cell textarea').getAttribute('readonly'),'');
  await mailPage.evaluate(()=>{navigator.clipboard.writeText=async value=>{window.copiedDnsValue=value;};});
  await mxRow.getByRole('button',{name:'Salin Nilai',exact:true}).click();assert.equal(await mailPage.evaluate(()=>window.copiedDnsValue),'provider-mx-example');
  for(const width of [320,390,768,1440]){await mailPage.setViewportSize({width,height:1000});for(const theme of ['light','dark']){await mailPage.evaluate(t=>document.documentElement.dataset.theme=t,theme);assert.equal(await mailPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'Email DNS overflow '+width);await mailPage.evaluate(()=>{document.activeElement?.blur();window.scrollTo(0,0);});await mailPage.screenshot({path:`test-results/email-dns-${width}-${theme}.png`,fullPage:true,animations:'disabled'});}}
  await mailPage.reload();await mailPage.locator('#mailDns .dns-record-table').waitFor();
  assert.equal(await mailPage.locator('#shortlinkDomainPanel').isVisible(),false);
  await mailPage.getByRole('link',{name:'Shortlink',exact:true}).click();await mailPage.locator('#shortlinkDomainPanel').waitFor({state:'visible'});assert.equal(await mailPage.locator('#emailDomainPanel').isVisible(),false);
  await mailPage.locator('.domain-tabs').getByRole('link',{name:'Email',exact:true}).click();await mailPage.locator('#emailDomainPanel').waitFor({state:'visible'});
  await mailPage.getByRole('link',{name:'Buka Inbox',exact:true}).click();await mailPage.locator('#mailBoxForm').waitFor({state:'visible'});
  await mailPage.waitForFunction(()=>!document.getElementById('mailCreateBox').disabled);
  await mailPage.locator('#mailDomainPicker summary').click();
  assert.equal(await mailPage.locator('#mailDomainOptions input').count(),2);
  assert.ok(!(await mailPage.locator('#mailDomainOptions').textContent()).includes('pending.example'));
  await mailPage.fill('#mailDomainSearch','second');assert.equal(await mailPage.locator('.mail-domain-option:visible').count(),1);
  await mailPage.keyboard.press('Enter');assert.equal(boxCreated,false);
  await mailPage.locator('.mail-domain-option:visible input').check();assert.equal(await mailPage.locator('#mailSelectedDomain').textContent(),'@second.example');
  await mailPage.fill('#mailLocalPart','Admin');assert.equal(await mailPage.locator('#mailAddressPreview').textContent(),'admin@second.example');
  await mailPage.locator('#mailDomainPicker summary').click();await mailPage.fill('#mailDomainSearch','does-not-exist');await mailPage.locator('#mailDomainEmpty').filter({hasText:'Tidak ada domain'}).waitFor();
  await mailPage.fill('#mailDomainSearch','own');await mailPage.locator('.mail-domain-option:visible input').check();
  await mailPage.click('#mailCreateBox');await mailPage.locator('#mailThreads').getByText('Private A',{exact:true}).waitFor();
  await mailPage.click('#mailLoadMore');await mailPage.locator('.mail-thread').nth(1).waitFor();assert.equal(await mailPage.locator('.mail-thread').count(),2);
  await mailPage.locator('#mailThreads').getByText('Private A',{exact:true}).click();await mailPage.locator('#mailMessage').filter({hasText:'Secret A'}).waitFor();assert.equal(await mailPage.locator('#mailMessage img').count(),0);assert.equal(await mailPage.evaluate(()=>window.emailXss),undefined);
  newMail=true;await mailPage.clock.fastForward(16000);await mailPage.locator('#mailThreads').getByText('Kode uji masuk',{exact:true}).waitFor();assert.match(await mailPage.locator('#mailMessage').textContent(),/Secret A/);
  await mailPage.locator('#mailMessage').getByRole('button',{name:'Balas',exact:true}).click();await mailPage.locator('#mailComposeDialog').waitFor({state:'visible'});assert.equal(await mailPage.locator('#mailTo').inputValue(),'sender@example.com');assert.equal(await mailPage.locator('#mailSubject').inputValue(),'Re: Private A');await mailPage.fill('#mailBody','Reply text');await mailPage.click('#mailSend');await mailPage.locator('#mailComposeNotice').filter({hasText:'Gagal sementara'}).waitFor();assert.equal(await mailPage.locator('#mailBody').inputValue(),'Reply text');sendFailure=false;await mailPage.click('#mailSend');await mailPage.locator('#mailComposeDialog').waitFor({state:'hidden'});assert.equal(sentPayloads.length,2);assert.equal(sentPayloads[0].request_id,sentPayloads[1].request_id);assert.equal(sentPayloads[1].thread_id,'thread-a');
  await mailPage.selectOption('#mailFolder','inbox');await mailPage.clock.fastForward(5000);
  await mailPage.locator('#mailDomainPicker summary').click();await mailPage.fill('#mailDomainSearch','');
  for(const width of [320,390,768,1440]){await mailPage.setViewportSize({width,height:950});for(const theme of ['light','dark']){await mailPage.evaluate(t=>document.documentElement.dataset.theme=t,theme);assert.equal(await mailPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,'Mail overflow '+width);await mailPage.evaluate(()=>document.fonts.ready);await mailPage.screenshot({path:`test-results/mail-${width}-${theme}.png`,fullPage:true,animations:'disabled'});}}
  assert.equal(await mailPage.evaluate(()=>Object.values(localStorage).some(v=>v.includes('Secret A'))),false);
  await mailPage.goto(base+'/#settings');await mailPage.click('#btnLogoutAdmin');await mailPage.locator('#viewAuth').waitFor({state:'visible'});assert.equal(await mailPage.locator('#mailThreads').textContent(),'');assert.equal(await mailPage.locator('#mailMessage').textContent(),'');
  mailUser={id:'mail-user-b',email:'b@example.test',isOperator:false};await mailPage.reload();await mailPage.locator('#cloudStatusText').filter({hasText:'Cloud Terhubung'}).waitFor({state:'attached'});await mailPage.goto(base+'/#mail');await mailPage.locator('#mailboxSelect').filter({hasText:'admin@other.example'}).waitFor();assert.ok(!(await mailPage.locator('#viewMail').textContent()).includes('Secret A'));assert.ok(!(await mailPage.locator('#mailThreads').textContent()).includes('Private A'));assert.deepEqual(errors,[]);await mailContext.close();
  console.log('PASS: domain submit reports empty input, wrong server session, denied access and DNS success; DNS Management guidance survives denied domain access, separate shortlink/email domain settings, real DNS value templates/copy, direct email-domain reload, private email setup, ready-domain search and selection, DNS gating, automatic arrival refresh preserving messages, inbox/reply, idempotent retry, safe text rendering, pagination, logout isolation and responsive light/dark views.');

} finally { await browser?.close(); server.kill(); }
