'use strict'

const { options, previewTime } = require('../../src/reminders/time')

const { test } = require('node:test'),
  assert = require('node:assert/strict')
const vm = require('node:vm'),
  fs = require('node:fs'),
  path = require('node:path')

const { webRoot } = require('../support/web-root')
// The production scripts run in a private test realm with fake controls.
// No user credentials, external requests, or timer waits.
function ui(script, fetch) {
  const map = new Map()
  function get(id) {
    if (!map.has(id))
      map.set(id, {
        classList: new Set(),
        hidden: false,
        value: '',
        textContent: '',
        children: [],
        replaceChildren(...nodes) {
          this.children = nodes
          this.textContent = nodes.map((n) => (typeof n === 'string' ? n : n.textContent)).join('')
        },
        append(...nodes) {
          this.children.push(...nodes)
        },
        add() {},
        focus() {},
        select() {},
        removeAttribute(k) {
          delete this[k]
        },
        setAttribute(k, v) {
          this[k] = v
        },
        addEventListener() {},
        querySelectorAll: () => [],
      })
    const node = map.get(id)
    node.classList.remove = (k) => node.classList.delete(k)
    return node
  }
  const date = get('dateButton'),
    type = get('typeButton')
  date.dataset = { time: 'date' }
  type.dataset = { time: 'type' }
  get('repeat').options = Object.entries(options).map(([value, text]) => ({ value, text }))
  get('presets').querySelectorAll = () => [date, type]
  const context = vm.createContext({
    document: {
      createElement: () => get(Symbol()),
      createDocumentFragment: () => ({
        children: [],
        append(...nodes) {
          this.children.push(...nodes)
        },
        cloneNode() {
          return { children: [...this.children] }
        },
      }),
      getElementById: get,
      querySelectorAll: () => [],
      addEventListener() {},
    },
    window: { addEventListener() {} },
    setInterval() {},
    setTimeout() {},
    clearTimeout() {},
    crypto,
    URL,
    AbortSignal,
    fetch,
    location: {
      origin: 'https://remind.kaveenk.com',
      href: 'https://remind.kaveenk.com/app',
      hash: '',
    },
    Option: class {},
  })
  vm.runInContext(fs.readFileSync(path.join(webRoot, script), 'utf8'), context, {
    filename: script,
  })
  return { get, run: (source) => vm.runInContext(source, context) }
}
function editor() {
  const { get, run } = ui('calendar.js', () => new Promise(() => {}))
  run("data={preferences:{zone:'America/Toronto'}};working={rule:'once',nap:false,change:0}")
  const pending = []
  const input = (phrase) => {
    get('phrase').value = phrase
    get('phrase').oninput()
    return run('working.read()')
  }
  const deliver = (i) => pending[i]()
  const now = Date.parse('2026-12-30T10:04:10Z')
  const install = run('fn=>{api=fn}')
  install(
    (route, b) =>
      new Promise((resolve) => {
        assert.equal(route, 'preview')
        pending.push(() => resolve(previewTime(b.when, 'America/Toronto', b.rule, now)))
      }),
  )
  return { get, run, pending, input, deliver }
}
test('a late response cannot override a new phrase, and the picker flushes only one preview', async () => {
  const { get, run, pending, input, deliver } = editor()
  const old = input('every day at 7am')
  const current = input('every weekday at 9am')
  const switchToDate = get('dateButton').onclick()
  assert.equal(pending.length, 2)
  deliver(1)
  await current
  await switchToDate
  assert.equal(get('date').value, '2026-12-30')
  assert.equal(get('time').value, '09:00')
  assert.equal(get('repeat').value, 'weekdays')
  const again = run('working.read()')
  deliver(2)
  await again
  deliver(0)
  assert.equal(await old, null)
  assert.match(get('preview').textContent, /9:00 AM EST · Weekdays/)
  await get('typeButton').onclick()
  assert.equal(get('phrase').value, '2026-12-30 09:00')
})
test('replacing a phrase resets inferred repeats and a manual Once uses the first matching date', async () => {
  const { get, run, input, deliver } = editor()
  let p = input('every Friday at 4pm')
  deliver(0)
  await p
  assert.equal(get('repeat').value, 'weekly')
  p = input('in 2 hours')
  deliver(1)
  await p
  assert.equal(get('repeat').value, 'once')
  p = input('every Friday at 4pm')
  deliver(2)
  await p
  get('repeat').value = 'once'
  await get('repeat').onchange()
  assert.equal(get('date-wrap').hidden, false)
  assert.equal(get('repeat').value, 'once')
  assert.equal(run('typedTime()'), '2027-01-01T16:00')
  p = run('working.read()')
  deliver(3)
  assert.equal((await p).rule, 'once')
})
test('the public verifier requires a successful rebuild and live comparison for this exact commit', async () => {
  const commit = '1'.repeat(40),
    bundle = 'a'.repeat(64),
    manifest = 'b'.repeat(64),
    requests = []
  const run = {
    id: 55,
    path: '.github/workflows/live.yml',
    head_sha: commit,
    head_branch: 'main',
    head_repository: { full_name: 'Kav-K/Bellmark' },
    event: 'push',
    status: 'completed',
    conclusion: 'success',
  }
  const stepNames = [
    'Rebuild the public commit',
    'Compare the rebuilt archive',
    'Check the attested archive',
  ]
  const job = {
    name: 'compare',
    head_sha: commit,
    conclusion: 'success',
    completed_at: '2026-12-30T04:02:00Z',
    steps: stepNames.map((name) => ({ name, conclusion: 'success' })),
  }
  const assets = [
    { name: 'bellmark.tar', digest: 'sha256:' + bundle },
    { name: 'release.json', digest: 'sha256:' + manifest },
    { name: 'bellmark.sigstore.json' },
  ]
  const { get } = ui('verify.js', async (url, opts) => {
    requests.push([url, opts])
    let value
    if (url.startsWith('/build.json?'))
      value = {
        commit,
        phoneCommit: commit,
        timeCommit: commit,
        checked: true,
        gateway: true,
        files: 77,
        challenge: url.split('=')[1],
        manifestSHA256: manifest,
        bundleSHA256: bundle,
        webAndBotCheckedAt: Date.now(),
        phoneCheckedAt: Date.now(),
        timeCheckedAt: Date.now(),
      }
    else if (url.endsWith('/commits/main')) value = { sha: commit }
    else if (url.endsWith('/releases/tags/build-' + commit)) value = { assets }
    else if (url.includes('/workflows/live.yml/runs?head_sha=' + commit))
      value = { workflow_runs: [run] }
    else if (url.includes('/runs/55/jobs')) value = { jobs: [job] }
    return { ok: !!value, json: async () => value }
  })
  await new Promise((r) => setImmediate(r))
  assert.equal(requests.length, 1)
  assert.match(requests[0][0], /^\/build.json/)
  const check = () => get('compare').onclick()
  await check()
  assert.ok(get('observation').classList.has('pass'))
  assert.equal(get('report').href, 'https://github.com/Kav-K/Bellmark/actions/runs/55')
  job.steps[0].conclusion = 'skipped'
  await check()
  assert.ok(!get('observation').classList.has('pass'))
  job.steps[0].conclusion = 'success'
  run.head_sha = '2'.repeat(40)
  await check()
  assert.ok(get('report').hidden)
  assert.ok(!get('observation').classList.has('pass'))
  run.head_sha = commit
  run.conclusion = 'failure'
  await check()
  assert.match(get('observation').textContent, /did not pass/)
  assets[0].digest = 'sha256:' + manifest
  await check()
  assert.ok(!get('result').classList.has('pass'))
  assert.ok(get('report').hidden)
  for (const [, o] of requests) {
    assert.equal(o.credentials, 'omit')
    assert.equal(o.referrerPolicy, 'no-referrer')
  }
})

test('public SMS preview matches the separate unchecked opt-in and never enrolls a caller', () => {
  const read = (f) =>
    fs
      .readFileSync(path.join(webRoot, f + '.html'), 'utf8')
      .replace(/\s+/g, ' ')
      .replace(/\s*\/?>/g, '>')
      .replace(/>\s+/g, '>')
      .replace(/\s+</g, '<')
  const terms = read('terms'),
    page = read('calendar'),
    privacy = read('privacy')
  const form = page.match(/<form id="text-form".*?<\/form>/)[0]
  const preview = terms.match(/<div class="sms-example".*?<\/div>/)[0]
  assert.equal(form.match(/<span>(.*?)<\/span>/)[1], preview.match(/<span>(.*?)<\/span>/)[1])
  assert.match(preview, /<input type="checkbox" disabled>/)
  assert.match(preview, /disabled>Save text preferences/)
  assert.match(terms, /id="sms"/)
  for (const text of [
    'recurring automated Bellmark',
    'Frequency varies',
    'Message and data rates may apply',
    'STOP',
    'HELP',
    'optional',
    '/privacy',
    '/terms',
  ])
    assert.ok(form.includes(text))
  assert.match(form, /id="text-agree" type="checkbox" autocomplete="off" required>/)
  assert.doesNotMatch(form, / checked/)
  assert.match(form, />Save text preferences/)
  assert.match(page, /id="text-off"/)
  assert.match(
    privacy,
    /We do not sell or share your SMS opt-in data or personal information with third parties for marketing purposes/,
  )
  assert.match(terms, />SMS Terms</)
  assert.equal(terms.match(/data:image\/jpeg;base64,/g)?.length, 3)
  assert.match(page, /id="code-agree" type="checkbox" required>/)
  assert.match(page, /id="calls" type="checkbox">/)
  assert.match(page, /id="test-call">Test important call/)
  assert.match(page, /one automated Bellmark call now/)
})
test('phone controls separate verification, an immediate test and opt-in for important reminders', () => {
  const { get, run } = ui('calendar.js', () => new Promise(() => {}))
  run(
    "data={preferences:{zone:'America/Toronto',installed:true,enabled:true},limits:{phone:1,call:1,verify:2},phone:{verified:false}};drawPrefs()",
  )
  assert.ok(!get('code-form').hidden && get('choices').hidden && get('test-call').disabled)
  run('data.phone.pending=1;drawPrefs()')
  assert.ok(get('code-form').hidden && !get('check-form').hidden)
  run(
    "data.phone={last:'0100',until:Date.now()+1e6,verified:true,calls:false,recent:[{kind:'verify',channel:'voice',at:Date.now(),status:'completed'}]};drawPrefs()",
  )
  assert.match(get('phone-receipt').textContent, /Verification call · completed/)
  assert.ok(!get('choices').hidden && !get('test-call').disabled && !get('calls').checked)
  get('important').checked = true
  get('important').onchange()
  assert.ok(get('per-phone').hidden)
  run('data.phone.calls=true;showPhoneOption()')
  assert.equal(get('per-phone').hidden, false)
  get('important').checked = false
  get('important').onchange()
  assert.ok(get('per-phone').hidden)
  run('data.limits.phone=0;drawPrefs()')
  assert.ok(get('test-call').disabled)
})

test('text signup and ordinary reminders work independently of calls and support an immediate opt-out', () => {
  const { get, run } = ui('calendar.js', () => new Promise(() => {}))
  run(
    "data={preferences:{zone:'America/Toronto',installed:true,enabled:true},limits:{phone:1,call:3,verify:2,sms:3},phone:{verified:true,until:Date.parse('2027-02-01T00:00Z'),smsAvailable:true,sms:false,calls:false,recent:[]}}; drawPrefs()",
  )
  assert.equal(get('text-form').hidden, false)
  assert.equal(get('text-agree').checked, false)
  assert.equal(get('text-off').hidden, true)
  run(
    "data.phone.sms=true;data.phone.recent=[{kind:'sms',signup:true,status:'delivered',at:Date.now()}];drawPrefs()",
  )
  assert.match(get('phone-receipt').textContent, /Text signup · delivered/)
  assert.equal(get('text-form').hidden, true)
  assert.equal(get('text-off').hidden, false)
  get('use-phone').checked = true
  run("working={previewDue:Date.parse('2027-01-04T17:00Z')};showPhoneOption()")
  assert.equal(get('per-phone').hidden, false)
  assert.match(get('planned-text').textContent, /Text at/)
  assert.match(run("textPlan(Date.parse('2027-01-04T12:59Z'),true)"), /quiet hours/)
  get('use-phone').checked = false
  run('showPhoneOption()')
  assert.match(get('planned-text').textContent, /Discord only/)
  run('data.limits.phone=0;drawPrefs()')
  assert.equal(get('text-off').hidden, false)
  assert.equal(get('text-form').hidden, true)
})

test('a fresh challenge shows a short retry countdown', () => {
  const { get, run } = ui('calendar.js', () => new Promise(() => {}))
  run('showRetryDelay(15000)')
  assert.ok(get('retry-code').disabled)
  assert.match(get('retry-code').textContent, /Try again in 1[45]s/)
  run('showRetryDelay(0)')
  assert.ok(!get('retry-code').disabled)
  assert.match(get('retry-code').textContent, /change number/)
})

test('call preview explains quiet hours, expiry, opt-in and test-call allowance', () => {
  const { get, run } = ui('calendar.js', () => new Promise(() => {}))
  run(
    "data={preferences:{zone:'America/Toronto',enabled:true,installed:true},limits:{phone:1,call:1},phone:{verified:true,calls:true,until:Date.parse('2027-03-01T00:00Z'),recent:[]}}",
  )
  const plan = (iso) => run("callPlan(Date.parse('" + iso + "'))")
  assert.match(plan('2027-01-04T13:59Z'), /quiet hours/)
  assert.match(plan('2027-01-04T14:00Z'), /^Call at/)
  assert.match(plan('2027-01-09T14:59Z'), /quiet hours/)
  assert.match(plan('2027-01-09T15:00Z'), /^Call at/)
  assert.match(plan('2027-01-09T23:00Z'), /quiet hours/)
  run('data.phone.urgent=true')
  assert.match(plan('2027-01-09T23:00Z'), /^Call at/)
  assert.match(plan('2027-03-01T00:00Z'), /expires/)
  run('data.phone.calls=false')
  assert.match(plan('2027-01-04T14:00Z'), /Enable important calls/)
  assert.doesNotMatch(plan('2027-01-04T14:00Z'), /verify your number/)
  run('data.phone.verified=false')
  assert.match(plan('2027-01-04T14:00Z'), /verify your number/)
  run('data.phone.verified=true')
  run(
    "data.phone.calls=true; data.phone.recent=[{at:Date.now(),kind:'call',sample:true}];updateCallSlot()",
  )
  assert.equal(get('test-call').disabled, true)
  assert.match(get('call-slot').textContent, /Test calls count/)
  run('data.phone.recent[0].at -= 2*phoneHour; data.limits.call=2; updateCallSlot()')
  assert.equal(get('test-call').disabled, false)
  assert.equal(get('call-slot').hidden, true)
  run("data.limits.call=1;data.phone.recent[0].at=Date.parse('2027-01-03T14:23:24Z')")
  assert.match(run('firstCallMinute()'), /9:24 AM EST/)
  assert.match(plan('2027-01-04T14:23Z'), /Call queued until at least/)
  assert.match(plan('2027-01-04T14:24Z'), /^Call at/)
  run(
    "data.limits.call=12;data.limits.callSpacingMs=120000;data.phone.recent[0].at=Date.parse('2027-01-04T14:00:00Z')",
  )
  assert.match(plan('2027-01-04T14:01Z'), /Call queued until at least/)
  assert.match(plan('2027-01-04T14:02Z'), /^Call at .*25 minutes/)
  run('data.phone.extendedWait=true;drawPrefs()')
  assert.ok(get('extended-wait').checked)
  assert.equal(get('extended-wait-row').hidden, false)
  assert.match(plan('2027-01-04T14:02Z'), /^Call at .*75 minutes/)
  get('calls').checked = false
  get('calls').onchange()
  assert.equal(get('extended-wait').checked, false)
  assert.equal(get('extended-wait-row').hidden, true)
})

test('returning from Settings reloads Discord changes without overwriting a draft', async () => {
  const { run } = ui('calendar.js', () => new Promise(() => {}))
  run(
    "data={};let reloads=0; navigate=next=>{view=next};refresh=async()=>{reloads++};view='settings';document.querySelector=()=>null",
  )
  await run('updateIfIdle()')
  assert.equal(run('reloads'), 0)
  await run('leaveSettings()')
  assert.equal(run('view'), 'list')
  assert.equal(run('reloads'), 1)
  run('document.querySelector=()=>({open:true})')
  await run('updateIfIdle()')
  assert.equal(run('reloads'), 1)
  run('document.querySelector=()=>null')
  await run('Promise.all([updateIfIdle(),updateIfIdle()])')
  assert.equal(run('reloads'), 2)
})

test('a delay preview moves with the clock without fetching, then stops for calendar dates', async () => {
  const { get, run, input, deliver, pending } = editor()
  const p = input('in 90 seconds')
  deliver(0)
  await p
  const now = Date.parse('2026-12-30T10:04:10Z')
  const announcement = get('time-announcement').textContent
  assert.match(announcement, /If saved now/)
  run('tickPreview(' + now + ')')
  assert.equal(get('time-announcement').textContent, announcement)
  assert.match(get('preview').textContent, /If saved now.*5:05:40 AM EST/)
  run('tickPreview(' + (now + 90000) + ')')
  assert.equal(run('working.previewDue'), now + 180000)
  assert.equal(pending.length, 1)
  const absolute = input('tomorrow at 9am')
  deliver(1)
  await absolute
  const label = get('preview').textContent
  run('tickPreview(' + now + ')')
  assert.equal(get('preview').textContent, label)
  assert.match(label, /9:00 AM EST/)
})

test('a disconnected calendar save reuses the form identifier on retry', async () => {
  const { get, run, input, deliver } = editor()
  const p = input('in 10 minutes')
  deliver(0)
  await p
  get('note').value = 'check the minutes'
  run('fn=>{globalThis.btoa=fn}')(btoa)
  const keys = []
  run('fn=>{api=fn}')(async (route, body) => {
    assert.equal(route, 'create')
    keys.push(body.once)
    throw new Error('connection lost')
  })
  run('let saved; run=(_,fn)=>{saved=fn()}')
  for (let i = 0; i < 2; i++) {
    get('form').onsubmit({ preventDefault() {}, submitter: get('save') })
    await assert.rejects(run('saved'), /connection lost/)
  }
  assert.match(keys[0], /^[A-Za-z0-9_-]{22}$/)
  assert.equal(keys[0], keys[1])
})

test('SMS details stay hidden until approved and unchecked until separately chosen', () => {
  const { get, run } = ui('calendar.js', () => new Promise(() => {}))
  run(
    "data={preferences:{zone:'America/Toronto',installed:true,enabled:true},limits:{phone:1,call:3,verify:2,sms:3},phone:{verified:true,until:Date.parse('2027-02-01T00:00Z'),smsAvailable:true,sms:false,calls:false,recent:[]}};drawPrefs()",
  )
  assert.equal(get('text-mode').hidden, true)
  assert.equal(run('textFormat()'), false)
  run('data.phone.detailsAvailable=true;drawPrefs()')
  assert.equal(get('text-mode').hidden, false)
  assert.equal(get('text-detail').checked, false)
  assert.equal(get('text-agree').checked, false)
  assert.equal(get('save-format').hidden, true)
  get('text-detail').checked = true
  assert.equal(run('textFormat()'), 'bellmark-details-v1')
  assert.equal(get('text-agree').checked, false)
  run('data.phone.sms=true;data.phone.detailed=true;drawPrefs()')
  assert.equal(get('text-detail').checked, true)
  assert.equal(get('save-format').hidden, false)
  assert.equal(get('save-format').disabled, true)
  get('text-detail').checked = false
  get('text-detail').onchange()
  assert.equal(get('save-format').disabled, false)
  assert.match(run("textPlan(Date.parse('2027-01-04T17:01Z'),true,true)"), /Discord link/)
  assert.match(run("textPlan(Date.parse('2027-01-04T17:01Z'),true,false)"), /note and schedule/)
  assert.doesNotMatch(run("textPlan(Date.parse('2027-01-04T17:01Z'),false,true)"), /Discord link/)
  run('data.phone.sms=false;data.phone.detailed=false;drawPrefs()')
  assert.equal(get('text-detail').checked, false)
  assert.equal(get('text-agree').checked, false)
})

test('A pending typed-note choice cannot silently turn into a Discord link opt-in', () => {
  const { get, run } = ui('calendar.js', () => new Promise(() => {}))
  run(
    "data={preferences:{zone:'America/Toronto',installed:true,enabled:true},limits:{phone:1,call:3,sms:30},phone:{verified:true,until:Date.parse('2027-02-01T00:00Z'),smsAvailable:true,sms:true,calls:false,recent:[]}};drawPrefs()",
  )
  assert.equal(get('text-mode').hidden, false)
  assert.equal(run('textFormat()'), false)
  assert.match(get('text-disclosure').textContent, /Pending carrier review/)
  get('text-detail').checked = true
  assert.equal(run('textFormat()'), 'bellmark-notes-v1')
  run('data.phone.notesRequested=true;data.phone.detailsAvailable=true;drawPrefs()')
  assert.equal(run('textFormat()'), 'bellmark-notes-v1')
  get('text-detail').checked = false
  assert.equal(run('textFormat()'), false)
})

test('typed notes at signup require an independent choice that cannot be upgraded on refresh', () => {
  const { get, run } = ui('calendar.js', () => new Promise(() => {}))
  run(
    "data={preferences:{zone:'America/Toronto',installed:true,enabled:true},limits:{phone:1,call:3,sms:30},phone:{verified:true,until:Date.parse('2027-02-01T00:00Z'),smsAvailable:true,notesAvailable:true,sms:false,calls:false,recent:[]}};drawPrefs()",
  )
  assert.equal(get('text-mode').hidden, false)
  assert.equal(get('save-format').hidden, true)
  assert.equal(get('text-detail').checked, false)
  assert.equal(get('text-mode-title').textContent, 'Include my typed reminder and time')
  assert.doesNotMatch(get('text-disclosure').textContent, /Pending carrier/)
  get('text-detail').checked = true
  assert.equal(get('text-agree').checked, false)
  assert.equal(run('textFormat()'), 'bellmark-notes-v1')
  run('data.phone.detailsAvailable=true')
  assert.equal(run('textFormat()'), false)
  run('drawTexts(true)')
  assert.equal(get('text-detail').checked, false)
  assert.equal(run('textFormat()'), false)
  run(
    'data.phone.detailsAvailable=false;data.phone.sms=true;data.phone.notesRequested=true;data.phone.detailed=true;drawPrefs()',
  )
  assert.equal(get('text-detail').checked, true)
  assert.match(get('text-status').textContent, /typed reminder/)
  assert.match(run("textPlan(Date.parse('2027-01-04T17:01Z'),true,true)"), /Generic alert/)
})

test('SMS pause and unsubscribe stay distinct across Discord and the web, without a second signup', () => {
  const { get, run } = ui('calendar.js', () => new Promise(() => {}))
  run(
    "data={preferences:{zone:'America/Toronto',installed:true,enabled:true},limits:{phone:1,call:3,verify:2,sms:30},phone:{verified:true,until:Date.now()+86400000,smsAvailable:true,notesAvailable:true,detailed:true,notesRequested:true,sms:true,calls:false,recent:[]}};drawPrefs()",
  )
  assert.equal(get('text-pause').textContent, 'Pause SMS')
  run('data.phone.sms=false;data.phone.smsPaused=true;drawPrefs()')
  assert.equal(get('text-pause').textContent, 'Resume SMS')
  assert.equal(get('text-pause').hidden, false)
  assert.equal(get('text-form').hidden, true)
  assert.equal(get('text-off').hidden, false)
  assert.equal(get('text-detail').checked, true)
  assert.match(get('text-status').textContent, /paused/)
  assert.match(run('textPlan(Date.now(),true)'), /paused/)
  run('data.limits.sms=0;drawPrefs()')
  assert.equal(get('text-off').hidden, false)
  assert.equal(get('text-pause').hidden, true)
  run(
    'data.limits.sms=30;data.phone.smsPaused=false;data.phone.notesRequested=false;data.phone.detailed=false;drawPrefs()',
  )
  assert.equal(get('text-form').hidden, false)
  assert.equal(get('text-agree').checked, false)
  assert.equal(get('text-detail').checked, false)
  assert.equal(get('text-pause').hidden, true)
})
test('Linked phones show a matching suffix and remove the last disconnected entry', () => {
  const { get, run } = ui('calendar.js', () => new Promise(() => {}))
  run(
    "data={preferences:{zone:'UTC'},devices:[{id:'hidden-XXXXX',platform:'ios',enabled:true,created:1000,seen:2000}]};drawDevices()",
  )
  const list = get('linked-phones')
  assert.equal(list.children[0].children[0].children[0].textContent, 'iPhone · XXXXX')
  assert.equal(list.children[0].children[1]['aria-label'], 'Disconnect iPhone · XXXXX')
  run('data.devices=[]; drawDevices()')
  assert.equal(list.children[0].textContent, 'No phones linked yet.')
})

test('new reminder link survives sign-in once and never opens the editor for suspended or missing installs', async () => {
  const { run } = ui('calendar.js', () => new Promise(() => {}))
  run(`
 let launches=0, savedReturn=null, logins=0
 const sessionStorage={setItem(k,v){savedReturn=v},getItem(){return savedReturn}, removeItem(){savedReturn=null}}
 const history={replaceState(a,b,url){location.hash=''}}
 navigate=()=>{};refresh=async()=>{};login=()=>{logins++};flash=()=>{}
 openForm=()=>{launches++}
 location.hash='#new'
 data=null
 `)
  await run('start()')
  assert.equal(run('logins'), 1)
  assert.equal(run('JSON.parse(savedReturn).dest'), '#new')
  assert.equal(run('launches'), 0)
  run("location.hash=''; data={preferences:{installed:true,zone:'America/Toronto'}}")
  await run('start()')
  assert.equal(run('savedReturn'), null)
  assert.equal(run('launches'), 1)
  await run('start()')
  assert.equal(run('launches'), 1)
  run("location.hash='#new'; data.suspended=true")
  await run('start()')
  run('data.suspended=false; data.preferences.installed=false')
  await run('start()')
  run("location.hash='#new-extra'; data.preferences.installed=true")
  await run('start()')
  assert.equal(run('launches'), 1)
  run("location.hash='#new'")
  await run('start()')
  assert.equal(run('launches'), 2)
  assert.equal(run('location.hash'), '')
})

test('the iPhone text agreement survives sign-in without requesting the agenda or preselecting consent', async () => {
  const { get, run } = ui('calendar.js', () => new Promise(() => {}))
  run(`
let pending=null, signedIn=false
const requested=[]
const sessionStorage={setItem(k,v){pending=v},getItem(){return pending},removeItem(){pending=null}}
const history={replaceState(a,b,dest){location.hash=dest.slice(4)}}
document.querySelector=()=>({})
location.hash='#settings/texts/app'
api=async path=>{
 requested.push(path)
 return signedIn ? {authenticated:true, name:'Test user',preferences:{zone:'America/Toronto',enabled:true,installed:true},limits:{phone:true,sms:30},phone:{verified:true,last:'0100',revision:'1234567890abcdefghijkl',notesAvailable:true,smsAvailable:true}}:{authenticated:false}
}
`)
  await run('start()')
  assert.equal(get('login').hidden, false)
  assert.equal(run('JSON.parse(pending).dest'), '#settings/texts/app')
  run("location.hash='';signedIn=true")
  await run('start()')
  assert.equal(run('pending'), null)
  assert.equal(get('dashboard').hidden, true)
  assert.equal(get('sms-sheet').hidden, false)
  assert.match(get('sms-account').textContent, /Test user.*0100/)
  assert.equal(get('text-form').hidden, false)
  assert.equal(get('text-agree').checked, false)
  assert.equal(get('text-detail').checked, false)
  assert.equal(get('sms-agreement').children[0], get('text-choices'))
  run('data.phone.sms=true;drawPrefs()')
  assert.equal(get('text-choices').hidden, true)
  assert.match(get('sms-next').textContent, /subscribed/)
  run('login()')
  assert.equal(get('sms-sheet').hidden, true)
  assert.equal(get('sms-account').textContent, '')
  assert.deepEqual(Array.from(run('requested')), ['phone/agreement', 'phone/agreement'])
})

test('same-tab shortcuts preserve edits, require consent to discard, and accept only known routes', () => {
  const { run } = ui('calendar.js', () => new Promise(() => {}))
  run(`
 let launches=0, confirmDiscard=null, busy=false, dest
 data={preferences:{installed:true,zone:'America/Toronto'}}
 const history={replaceState(a,b,url){location.hash=url.replace('/app','')}}
 document.querySelector=()=>busy
 openForm=()=>{launches++}
 navigate=(mode,push,key)=>{view=mode;dest=key}
 withSavedSettings=fn=>{confirmDiscard=fn}
 const visit=hash=>{location.hash=hash;followShortcut()}
 visit('#settings/discord')
 `)
  assert.equal(run('dest'), 'discord')
  run("changedSettings=true;currentSection='discord';visit('#new')")
  assert.equal(run('launches'), 0)
  assert.equal(run('location.hash'), '#settings/discord')
  run('confirmDiscard(); busy=true; visit("#new")')
  assert.equal(run('launches'), 1)
  run("busy=false;visit('#settings/unknown');visit('#new-extra');data.suspended=true;visit('#new')")
  assert.equal(run('launches'), 1)
  assert.equal(run('view'), 'list')
})

test('a settings link writes only the requested pane even if reloaded during navigation', () => {
  const { run } = ui('calendar.js', () => new Promise(() => {}))
  run(`
 const writes=[]
 const history={replaceState(a,b,url){writes.push(url)}}
 drawPrefs=()=>{};forgetFeed=()=>{}
 data={preferences:{installed:true,zone:'America/Toronto'}}
 openShortcut('#settings/calendar')
 openShortcut('#settings/discord')
 openShortcut('#settings')
 `)
  assert.deepEqual(Array.from(run('writes')), [
    '/app#settings/calendar',
    '/app#settings/discord',
    '/app#settings',
  ])
})
