'use strict'
// Exercise the shipped factory with the DSH 0.2.2 sidebar shape and local service doubles.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { JSDOM } = require('jsdom')
const bundle = readFileSync(require.resolve('../lib/client.js'), 'utf8')
const flush = () => new Promise(resolve => setImmediate(resolve))

function source(state) {
  const listeners = new Set()
  return {
    getSnapshot: () => state,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    update(patch) { Object.assign(state, patch); for (const fn of [...listeners]) fn() },
    listeners,
  }
}

async function setup(t, { mode, noStore = false, english = false, createAccess = true } = {}) {
  const { window } = new JSDOM(`<main>
    <div data-sidebar-workspace-header><div><input type="text" tabindex="-1"><button>×</button></div></div>
    <div data-sidebar-list-area><div id="original">Original list</div></div>
  </main>`, { url: 'https://example.test/', runScripts: 'outside-only' })
  const { document, localStorage } = window
  const $ = selector => document.querySelector(selector)
  const all = selector => [...document.querySelectorAll(selector)]
  const native = $('input')
  const transfers = [], calls = [], moves = [], opened = [], started = [], disposers = []
  let createAllowed = createAccess
  const accessListeners = new Set()
  const whenAccess = (workspaceId, action, callback) => {
    assert.equal(action, 'session/create')
    let stop
    const reconcile = () => {
      if (createAllowed && stop === undefined) stop = callback()
      else if (!createAllowed && stop !== undefined) { const dispose = stop; stop = undefined; dispose() }
    }
    accessListeners.add(reconcile)
    reconcile()
    return () => {
      accessListeners.delete(reconcile)
      if (stop !== undefined) { const dispose = stop; stop = undefined; dispose() }
    }
  }
  native.oninput = () => transfers.push(native.value)
  native.nextElementSibling.onclick = () => { native.tabIndex = -1; native.value = '' }
  const sessions = source({ byId: {
    a: { title: 'first', updatedAt: 9 }, b: { title: '<b>second</b>', updatedAt: 1 },
    hidden: { title: 'deep' }, archived: { title: 'archived' },
  } })
  const workspaces = source({
    items: [
      { workspaceId: 'ds', title: 'DeepSeek', sessionIds: ['a', 'archived'] },
      { workspaceId: 'other', title: 'Other', sessionIds: ['hidden'] },
      { workspaceId: 'api', title: 'deepseek-api', sessionIds: ['b'] },
    ], archivedSessionIds: ['archived'], pinnedSessionIds: [],
  })
  const view = source({ archivedFilter: 'default', orderBy: 'updated', groupExpansion: { ds: false } })
  const ctx = {
    get: key => ctx[key],
    inject: (keys, fn) => fn(ctx),
    effect(fn) { disposers.push(fn()) },
    sessions: { list: sessions }, workspaces: { list: workspaces, insertBefore: async (...args) => moves.push(args) },
    locale: { bind: () => key => key },
    uiWorkspace: {
      openSession: id => opened.push(id),
      startSession: id => started.push(id),
      whenAccess,
    },
    slots: {
      inject: (_, fn) => fn(), register: () => {},
      entries: key => key === 'sidebar.workspaces' && !noStore ? [{ store: { create: () => view } }] : [],
    },
  }
  Object.defineProperty(window.navigator, 'language', { value: english ? 'en-US' : 'zh-CN' })
  if (mode) localStorage.setItem('dsh-workspace-sort.searchMode', mode)
  let api, pinned = ['ds']
  window.fetch = async (url, options) => {
    const method = url.split('/').pop()
    const { workspaceId } = JSON.parse(options.body)
    if (method !== 'diagReport') calls.push([method, workspaceId])
    if (method === 'pin') pinned = [workspaceId, ...pinned]
    if (method === 'unpin') pinned = pinned.filter(id => workspaceId !== id)
    return { json: async () => ({ ok: true, value: { pinned, sortMode: 'manual' } }) }
  }
  window.__ModuleLoader__ = { load: entry => { api = entry.factory(() => ({ createElement() {} })) } }
  window.eval(bundle)
  api.apply(ctx)
  const dispose = () => { for (const fn of disposers.splice(0).reverse()) fn?.() }
  t.after(() => { dispose(); window.close() })
  await flush()
  assert.equal($('.dws-modes'), null)
  native.tabIndex = 0
  await flush()
  const type = text => {
    const el = $('[data-dws-input]')
    el.value = text
    el.dispatchEvent(new window.Event('input', { bubbles: true }))
  }
  const setCreateAccess = value => {
    createAllowed = value
    for (const reconcile of [...accessListeners]) reconcile()
  }
  return {
    api, $, all, native, type, opened, started, calls, moves, transfers, view, workspaces, window, dispose,
    setCreateAccess,
  }
}

test('typing and switching never reorder; preserve keywords, grouping, and native list', async t => {
  const { $, all, native, type, calls, moves, transfers, view, window } = await setup(t)
  assert.equal($('.dws-modes button').textContent, '对话')
  native.value = 'DEEP'
  $('.dws-modes button:last-child').click()
  assert.equal($('[data-dws-input]').value, 'DEEP')
  assert.deepEqual(all('summary span').map(e => e.textContent), ['DeepSeek', 'deepseek-api'])
  assert.equal(all('details[open]').length, 2)
  assert.equal(all('.dws-session').length, 2)
  assert.equal(window.getComputedStyle($('#original')).display, 'none')
  assert.equal($('.dws-session b'), null)
  assert.equal($('[data-dsh-ws-divider]').dataset.workspace, 'api')
  type('not found')
  assert.equal($('.dws-results p').textContent, '没有匹配的工作区')
  type('')
  assert.equal($('.dws-results'), null)
  type('api')
  $('.dws-modes button').click()
  assert.equal(native.value, 'api')
  assert.deepEqual(transfers, ['', 'api'])
  assert.notEqual(window.getComputedStyle($('#original')).display, 'none')
  assert.deepEqual(view.getSnapshot().groupExpansion, { ds: false })
  await flush()
  assert.deepEqual(calls, [['state', undefined]])
  assert.deepEqual(moves, [])
})

test('pin acts on the full registry; live filter, selection and Escape clean up', async t => {
  const { $, all, type, calls, moves, opened, view, native, window } = await setup(t, { mode: 'workspace' })
  type('deep')
  $('details:last-child .dsh-ws-pin').click()
  await flush()
  assert.deepEqual(calls.at(-1), ['pin', 'api'])
  assert.equal(moves.length, 1, 'must move across the filtered-out workspace')
  assert.equal(all('.dsh-ws-pin[data-pinned="1"]').length, 2)
  assert.equal($('[data-dsh-ws-divider]'), null)
  assert.equal($('details:last-child').open, true)
  $('details:last-child .dsh-ws-pin').click()
  await flush()
  assert.deepEqual(calls.at(-1), ['unpin', 'api'])
  $('details:last-child').open = false
  view.update({ archivedFilter: 'show' })
  assert.equal($('details:last-child').open, false)
  assert.equal($('.dws-session:disabled').title, 'archived')
  $('.dws-session:disabled').click()
  assert.deepEqual(opened, [])
  $('.dws-session').click()
  await flush()
  assert.deepEqual(opened, ['a'])
  assert.equal($('.dws-modes'), null)
  native.tabIndex = 0
  await flush()
  type('deep')
  $('[data-dws-input]').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await flush()
  assert.equal(view.listeners.size, 0)
  assert.equal($('[data-dws-hidden]'), null)
})

test('searched workspaces offer New Session under the workspace create grant', async t => {
  const { $, all, type, started, native, setCreateAccess } = await setup(t, { mode: 'workspace' })
  type('deep')
  const buttons = () => all('.dws-new')
  assert.deepEqual(buttons().map(button => button.closest('details').dataset.workspace), ['ds', 'api'])
  assert.equal(buttons()[0].title, '新会话')
  assert.equal(buttons()[0].getAttribute('aria-label'), '在“DeepSeek”中新建会话')
  assert.ok(buttons()[0].querySelector('svg path'))
  setCreateAccess(false)
  await flush()
  assert.equal(buttons().length, 0)
  setCreateAccess(true)
  await flush()
  assert.equal(buttons().length, 2)
  buttons()[0].click()
  await flush()
  assert.deepEqual(started, ['ds'])
  assert.equal($('.dws-results'), null)
  assert.equal($('.dws-modes'), null)
  native.tabIndex = 0
  await flush()
  type('api')
  buttons()[0].click()
  await flush()
  assert.deepEqual(started, ['ds', 'api'])
})

test('footer uses DSH menu material, one visible label and right-side state indicators', async t => {
  const { api, $, all } = await setup(t)
  api.openPanel(api.getSorter())
  const panel = $('[role="dialog"][data-menu-material]')
  assert.ok(panel.classList.contains('dsh-ws-surface'))
  assert.equal(panel.textContent, '工作区排序方式手动排序最近更新立即排序启用工作区搜索')
  assert.deepEqual(all('[role="dialog"] button[aria-pressed="true"]').map(b => b.textContent), ['手动排序', '启用工作区搜索'])
  const css = $('style[data-dsh-ws-sort="style"]').textContent
  for (const token of ['--dsw-specific-menu', '--dsw-menu-backdrop-filter', '--dsw-elevation-panel', '--dsw-alias-label-primary', '--dsw-alias-border-l2']) {
    assert.ok(css.includes('var(' + token), token)
  }
  assert.ok(css.includes('button[aria-pressed="true"]::after'))
  assert.doesNotMatch(css + panel.outerHTML, /#1f1f22|--dsw-alias-bg-elevated/)
})

test('panel toggle, English labels, sidebar remount and disposal', async t => {
  const { api, $, all, type, dispose, window, view } = await setup(t, { english: true })
  assert.equal($('.dws-modes button').textContent, 'Chats')
  $('.dws-modes button:last-child').click()
  type('api')
  api.openPanel(api.getSorter())
  const toggle = () => all('[role="dialog"] button').find(b => b.textContent.includes('Workspace search')).click()
  toggle()
  assert.equal($('.dws-modes'), null)
  assert.equal($('[data-dws-filtered]'), null)
  assert.equal(window.localStorage.getItem('dsh-workspace-sort.searchEnabled'), 'false')
  toggle()
  assert.ok($('[data-dws-input]'))
  api.closePanel()
  const header = $('[data-sidebar-workspace-header]')
  header.innerHTML = '<div><input type="text" tabindex="0"><button>×</button></div>'
  await flush()
  assert.equal(all('.dws-modes').length, 1)
  type('api')
  dispose()
  await flush()
  assert.equal(view.listeners.size, 0)
  assert.equal($('.dws-modes'), null)
  assert.equal($('[data-dws-hidden]'), null)
})

test('missing view store leaves native input and sorter available', async t => {
  const { api, $, native } = await setup(t, { noStore: true })
  assert.equal($('.dws-modes'), null)
  assert.equal(native.tabIndex, 0)
  assert.equal(api.getSorter().state.ready, true)
})
