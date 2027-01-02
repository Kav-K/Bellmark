'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { webRoot } = require('../support/web-root')
const root = path.resolve(__dirname, '../..')

test('the live verification page points to the actual public sources after moves', () => {
  const page = fs.readFileSync(path.join(webRoot, 'verify.html'), 'utf8')
  const targets = [...page.matchAll(/data-code="([^"]+)"/g)].map((match) => match[1])
  assert.ok(
    targets.includes('src/discord/intake.js') && targets.includes('tests/discord/privacy.test.js'),
  )
  for (const file of targets) {
    assert.ok(fs.statSync(path.join(root, file)).isFile(), file)
    assert.ok(page.includes('https://github.com/Kav-K/Bellmark/blob/main/' + file + '"'), file)
  }
})
test('all relative references in the public guides resolve in the checkout', () => {
  const docs = fs.readdirSync(root, { recursive: false }).filter((name) => name.endsWith('.md'))
  for (const name of fs.readdirSync(path.join(root, 'docs'), { recursive: true }))
    if (name.endsWith('.md')) docs.push('docs/' + name)
  for (const doc of docs) {
    const raw = fs.readFileSync(path.join(root, doc), 'utf8')
    for (const [, href] of raw.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(?:https?:|mailto:|#)/.test(href)) continue
      const target = path.resolve(root, path.dirname(doc), href.split('#')[0])
      assert.ok(target.startsWith(root + path.sep) && fs.existsSync(target), doc + ' → ' + href)
    }
  }
})
test('the compiled calendar has unique controls and all fixed JS selectors refer to existing elements', () => {
  const page = fs.readFileSync(path.join(webRoot, 'calendar.html'), 'utf8')
  const ids = [...page.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1])
  assert.equal(new Set(ids).size, ids.length)
  const js = fs.readFileSync(path.join(webRoot, 'calendar.js'), 'utf8')
  for (const [, id] of js.matchAll(
    /(?:\$|\bvisible|\bon|\bsubmit|\btxt)\(\s*'([\w-]+)'(?=\s*[,\)])/g,
  )) {
    assert.ok(ids.includes(id), 'missing #' + id)
  }
  for (const file of ['site.js', 'calendar.js', 'verify.js', 'limits.js']) {
    const source = fs.readFileSync(path.join(webRoot, file), 'utf8')
    assert.doesNotThrow(() => new (require('node:vm').Script)(source))
  }
})

test('calendar login does not build menus and both signed-in zone selectors keep the saved zone on Safari', () => {
  const bundle = fs.readFileSync(path.join(webRoot, 'calendar.js'), 'utf8')
  assert.doesNotMatch(bundle, /\bnew\s+Option\s*\(/)
  const source = fs.readFileSync(path.join(root, 'static/calendar/controls.js'), 'utf8')
  const vm = require('node:vm')
  for (const supported of [true, false]) {
    let scans = 0
    const fields = new Map(
      ['tz', 'welcome-zone'].map((id) => [
        id,
        {
          options: [],
          append(option) {
            this.options.push(option)
          },
          replaceChildren(fragment) {
            this.options = fragment.items
          },
        },
      ]),
    )
    const document = {
      getElementById: (id) => fields.get(id),
      createElement(tag) {
        assert.equal(tag, 'option')
        return {
          append(suffix) {
            this.textContent += suffix
          },
        }
      },
      createDocumentFragment() {
        return {
          items: [],
          append(o) {
            this.items.push(o)
          },
          cloneNode() {
            return { items: this.items.map((o) => ({ ...o })) }
          },
        }
      },
    }
    const context = vm.createContext({
      document,
      Intl: {
        DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: 'America/New_York' }) }),
        supportedValuesOf() {
          scans++
          if (!supported) throw new RangeError()
          return Intl.supportedValuesOf('timeZone')
        },
      },
    })
    vm.runInContext(source, context)
    assert.equal(scans, 0)
    assert.equal(fields.get('tz').options.length, 0)
    context.selectZone('Canada/Pacific')
    context.selectZone('UTC')
    context.selectZone('Canada/Pacific')
    assert.equal(scans, 1)
    for (const field of fields.values()) {
      assert.equal(field.value, 'Canada/Pacific')
      assert.equal(field.options.filter((o) => o.value === 'Canada/Pacific').length, 1)
      assert.equal(field.options.filter((o) => o.textContent.includes('This device')).length, 1)
      assert.equal(field.options[0].textContent, 'America/New York · This device')
      if (supported) assert.ok(field.options.some((o) => o.value === 'Pacific/Auckland'))
    }
    assert.notEqual(fields.get('tz').options[0], fields.get('welcome-zone').options[0])
  }
})
