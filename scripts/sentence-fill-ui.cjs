// Exercise the built clients without login credentials, a running service or a database.
// Every browser request is fulfilled from the local build or synthetic fixtures.
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict')
const runtime = path.join(process.env.USERPROFILE || '', '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const { chromium } = require(fs.existsSync(runtime) ? runtime : 'playwright')
const root = path.resolve(__dirname, '..'), out = path.join(root, '.local/verification/sentence')
const origin = 'http://127.0.0.1:18463'
const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0,10)
const tomorrow = new Date(Date.parse(today) + 86400000).toISOString().slice(0,10)
const now = today + 'T09:00'
const venues = ['第一会议室','图书馆报告厅'].map((name, i) => ({
  id:i+1, version:1, name, location:i ? '图书馆一层' : '行政楼二层', enabled:true, note:'', capacity:60,
  hours:[{ days:[1,2,3,4,5,6,7], start:'08:00', end:'20:00' }],
}))
const samples = {
  repair: '教学楼 A302，投影仪开机后无画面，已检查信号线',
  leave: '明天上午九点到十一点请病假，去医院复查',
  meeting: '明天下午两点到三点半，在图书馆报告厅召开教学例会',
  booking: '明天 14:00-15:30，图书馆报告厅，教研分享，45人',
}
function fixtures(role) {
  const user = { id:1, enabled:true, roles:[role], unitName:'教研组', unitId:1, username:'demo', name:'林老师' }
  return {
    'auth/me':user, 'auth/login':{ token:'fixture', user },
    'workbench':{ today, todayCount:0, pending:[], mine:[], tasks:[], repairs:[], leaves:[], meetings:[], bookings:[], announcements:[] },
    'meetings/audience':{ now, today, units:[{ id:1, name:'教研组' }], users:[user] },
    'venues':{ now, venues },
    'leaves/check':{ now, minutes:120, conflicts:[], schedules:[] },
    'bookings/check':{ now, available:false, pending:0, reason:'该时段已有预约', conflicts:[] },
  }
}
async function check(browser, mode, mobile) {
  const device = mobile ? 'h5' : 'web'
  const dist = path.join(root, mobile ? 'apps/miniapp/dist/build/h5' : 'apps/web/dist')
  const mock = fixtures(mode === 'meeting' ? 'administrator' : 'teacher')
  const page = await browser.newPage({
    viewport:mobile ? {width:408,height:940} : {width:1450,height:1140},
    isMobile:mobile, hasTouch:mobile, serviceWorkers:'block', deviceScaleFactor:1.25,
  })
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.setDefaultTimeout(6500)
  await page.route('**/*', route => {
    const req = route.request(), url = new URL(req.url())
    if (url.origin !== origin) return route.abort()
    const name = url.pathname
    if (name.startsWith('/api/v1/')) {
      const endpoint = name.slice('/api/v1/'.length)
      if (req.method() !== 'GET' && !['auth/login','leaves/check','bookings/check'].includes(endpoint)) errors.push('Unexpected write ' + endpoint)
      const json = endpoint.endsWith('/availability') ? {now, date:url.searchParams.get('date'), free:[], busy:[], open:[]}
        : endpoint.includes('unread') ? { unread:0 } : mock[endpoint] ?? []
      return route.fulfill({json})
    }
    const file = path.resolve(dist, name === '/' ? 'index.html' : name.slice(1))
    return file.startsWith(dist + path.sep) && fs.existsSync(file) ? route.fulfill({path:file}) : route.abort()
  })
  const hit = selector => mobile ? page.tap(selector) : page.click(selector)
  const input = '#sentence-input' + (mobile ? ' textarea' : '')
  const value = (selector, kind = 'input') => page.inputValue('#' + selector + (mobile ? ' ' + kind : ''))
  try {
    if (!mobile) await page.addInitScript(() => sessionStorage.setItem('campus-office.v1.session','fixture'))
    await page.goto(origin + '/')
    if (mobile) {
      await page.locator('input').first().fill('demo')
      await page.locator('input').last().fill('fixture')
      await page.getByText('登录',{exact:true}).last().tap()
    }
    await hit((mobile ? '#desk-' : '#nav-') + (mode === 'booking' ? 'venues' : mode+'s'))
    const open = mobile && mode === 'booking' ? '[data-book-venue="1"]' : '#' + mode + '-create'
    await hit(open)
    if (mode === 'repair') await page.fill('#repair-title' + (mobile ? ' input' : ''),'保留手填标题')
    await page.fill(input, samples[mode])
    await hit('#sentence-parse')
    await page.waitForSelector('#sentence-apply')
    if (mode === 'repair') {
      assert.equal(await value('repair-place'), '')
      assert.match(await page.innerText('.sentence'), /保留手填标题/)
      await hit('#sentence-description')
    }
    if (mode === 'booking' || mode === 'leave') await hit('#sentence-all')
    await page.locator('.sentence').evaluate(el => el.scrollIntoView({block:'center'}))
    await page.waitForTimeout(350)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    await page.locator('.sentence').screenshot({path:path.join(out,device+'-'+mode+'.png'),animations:'disabled'})
    await hit('#sentence-apply')
    await page.waitForSelector('#sentence-apply',{state:'hidden'})
    if (mobile) await page.waitForTimeout(180) // uni-input reflects model updates on the next render.
    if (mode === 'repair') {
      assert.equal(await value('repair-place'), '教学楼 A302')
      assert.equal(await value('repair-title'), '保留手填标题')
      assert.equal(await value('repair-description','textarea'), '')
      await hit('#sentence-parse')
      await page.fill(input,'另一个故障')
      await page.waitForSelector('#sentence-apply',{state:'hidden'})
      if (!mobile) {
        await hit('.el-drawer__close-btn:visible')
        await page.locator('.el-message-box__btns .el-button--primary').click()
        await page.waitForSelector(input,{state:'hidden'})
        await hit(open)
        assert.equal(await page.inputValue(input),'')
      }
    } else {
      const leave = mode === 'leave'
      assert.equal(await page.inputValue('#'+mode+'-start'),tomorrow+(leave?'T09:00':'T14:00'))
      assert.equal(await page.inputValue('#'+mode+'-end'),tomorrow+(leave?'T11:00':'T15:30'))
      if (leave) {
        assert.equal(await value('leave-reason','textarea'),'去医院复查')
        if (mobile) await page.waitForSelector('#leave-kind-病假.active')
        else assert.equal(await value('leave-kind'),'病假')
      } else if (mode === 'meeting') {
        assert.equal(await value('meeting-title'),'教学例会')
        assert.equal(await value('meeting-mode'),'venue')
        assert.equal(await value('meeting-venue'),'2')
        assert.equal(await value('meeting-opens'),tomorrow+'T13:45')
      } else {
        assert.equal(await value(mobile?'booking-count':'booking-people'),'45')
        assert.equal(await value('booking-purpose','textarea'),'教研分享')
        if (!mobile) assert.equal(await value('booking-venue'),'2')
        const req = page.waitForRequest('**/bookings/check')
        await hit('#booking-check')
        assert.equal((await req).postDataJSON().venueId,2)
        await page.getByText('该时段已有预约',{exact:false}).first().waitFor()
      }
    }
    assert.deepEqual(errors,[])
    console.log('OK',device,mode)
  } catch(e) {
    console.error(device,mode,errors,(await page.innerText('body')).slice(-350))
    throw e
  } finally { await page.close() }
}
async function main(){
  fs.mkdirSync(out,{recursive:true})
  const browser = await chromium.launch({channel:'msedge',headless:true})
  try {
    for(const mobile of [false,true]) {
      if(process.argv[2] && process.argv[2] !== (mobile?'h5':'web')) continue
      for(const mode of Object.keys(samples)) if(!mobile || mode !== 'meeting') await check(browser,mode,mobile)
    }
  } finally { await browser.close() }
}
main().catch(e => { console.error(e.message); process.exitCode=1 })
