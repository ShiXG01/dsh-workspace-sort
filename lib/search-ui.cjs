'use strict'

const { searchGroups, findDividerWorkspaceId, DIVIDER_ATTR, PIN_CLASS, pinLabel } = exports
const MODE = 'dsh-workspace-sort.searchMode'
const ENABLED = 'dsh-workspace-sort.searchEnabled'
const copy = {
  zh: {
    chat: '对话',
    folder: '工作区',
    placeholder: '搜索工作区名称',
    results: '匹配的工作区',
    empty: '暂无可见对话',
    archived: '已归档',
    pinned: '置顶',
    running: '运行中',
    noMatch: '没有匹配的工作区',
    newSession: '新会话',
    newSessionAria: '在“{name}”中新建会话',
  },
  en: {
    chat: 'Chats',
    folder: 'Workspaces',
    placeholder: 'Search workspace names',
    results: 'Matching workspaces',
    empty: 'No visible chats',
    archived: 'Archived',
    pinned: 'Pinned',
    running: 'Running',
    noMatch: 'No matching workspaces',
    newSession: 'New session',
    newSessionAria: 'New session in {name}',
  },
}

const css = `
  .dws-modes {
    display: flex; flex: none; gap: 2px; margin: 2px 0 6px; padding: 3px;
    border-radius: 9px; background: var(--dsw-alias-interactive-bg-hover, #8882);
  }
  .dws-modes button, .dws-results .dws-session, .dws-results summary {
    font: inherit; font-size: 13px; color: inherit; cursor: pointer;
    border: 0; background: transparent; border-radius: 6px; min-width: 0;
  }
  .dws-modes button { flex: 1; line-height: 24px; font-size: 12px; opacity: .75; }
  .dws-modes button[aria-pressed=true] { background: color-mix(in srgb, currentColor 12%, transparent); opacity: 1; font-weight: 600; }
  [data-dws-hidden], [data-dws-filtered] > :not(.dws-results) { display: none !important; }
  .dws-results { color: var(--dsw-alias-label-primary, inherit); padding-bottom: 12px; }
  .dws-results summary:hover .dsh-ws-pin { opacity: 1; }
  .dws-new {
    box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center;
    width: 20px; height: 20px; padding: 0; border: 0; flex: none; cursor: pointer;
    background: transparent; color: var(--dsw-alias-label-tertiary, #9a9a9a);
    border-radius: var(--dsw-radius-sm, 4px); opacity: 0;
    transition: opacity .12s ease, color .12s ease;
  }
  .dws-new:focus-visible { opacity: 1; outline: 1px solid var(--dsw-alias-border-focus, #4c8dff); }
  .dws-results summary:hover .dws-new, .dws-results summary:focus-within .dws-new { opacity: 1; }
  .dws-new:hover { color: var(--dsw-alias-label-primary, inherit); background: var(--dsw-alias-interactive-bg-hover, #8882); }
  @media (prefers-reduced-motion: reduce) { .dws-new { transition: none; } }
  .dws-results details + details { margin-top: 6px; }
  .dws-results summary, .dws-results .dws-session {
    box-sizing: border-box; display: flex; align-items: center; width: 100%;
    gap: 7px; min-height: 30px; padding: 4px 8px; text-align: left;
  }
  .dws-results summary { font-weight: 600; list-style: none; }
  .dws-results summary::before { content: '›'; font-size: 16px; opacity: .7; }
  .dws-results details[open] summary::before { transform: rotate(90deg); }
  .dws-results .dws-session { padding-left: 23px; }
  .dws-results span { flex: 1; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .dws-results small { opacity: .7; font-size: 11px; }
  .dws-results .dws-session:disabled { opacity: .55; cursor: default; }
  .dws-results .dws-session[aria-current], .dws-results .dws-session:enabled:hover, .dws-results summary:hover, .dws-modes button:hover {
    background: var(--dsw-alias-interactive-bg-hover, #8882);
  }
  .dws-results p { font-size: 12px; opacity: .7; margin: 10px 0 10px 23px; }
`

function element(tag, text) {
  const el = document.createElement(tag)
  if (text !== undefined) el.textContent = text
  return el
}

// The sidebar's own New Session glyph, drawn locally so the plugin does not
// depend on the host's icon sprite names.
function newChatIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('width', '14')
  svg.setAttribute('height', '14')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1')
  svg.setAttribute('aria-hidden', 'true')
  for (const d of [
    'M2.37091 11.2501C1.58745 9.89288 1.32067 8.29835 1.61969 6.76006C1.91872 5.22177 2.76342 3.8433 3.99826 2.87846C5.2331 1.91362 6.77494 1.42737 8.33988 1.50925C9.90482 1.59113 11.3875 2.23562 12.5149 3.32406C13.6425 4.41269 14.3387 5.87206 14.4754 7.4334C14.612 8.99474 14.18 10.5529 13.2587 11.8209C12.3375 13.0888 10.9891 13.9813 9.46194 14.3337C8.18691 14.628 6.85895 14.5294 5.64989 14.0605C5.1712 13.8748 4.76962 13.4932 4.26534 13.3967C3.67413 13.2835 2.95257 13.5598 2.03794 14.3337',
    'M8 5V11',
    'M5 8H11',
  ]) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('d', d)
    svg.append(path)
  }
  return svg
}

// The original field is React-controlled. Only transfer a query when the
// user switches modes; typing in the local field never calls session.search.
function transfer(input, value) {
  if (input.value === value) return
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function mount(services, input, list, view, guard) {
  const { workspaces, sessions, sorter, t, text, lang, pinIcon, openSession, startSession, canCreate } = services
  const root = input.parentElement
  const clear = input.nextElementSibling
  const bar = element('div')
  bar.className = 'dws-modes'
  const chat = element('button', text.chat)
  const folder = element('button', text.folder)
  chat.type = folder.type = 'button'
  bar.append(chat, folder)
  const field = element('input')
  field.type = 'text'
  field.className = input.className
  field.dataset.dwsInput = ''
  field.maxLength = input.maxLength > 0 ? input.maxLength : 500
  field.placeholder = text.placeholder
  field.setAttribute('aria-label', field.placeholder)
  const panel = element('div')
  panel.className = 'dws-results'
  panel.setAttribute('aria-label', text.results)
  panel.setAttribute('role', 'region')
  let local = false
  let previousQuery = ''
  let previousRows = ''
  let previousScroll = 0
  let unsubs = []

  function restoreList() {
    for (const off of unsubs) off()
    unsubs = []
    if (panel.parentElement) {
      panel.remove()
      list.removeAttribute('data-dws-filtered')
      list.scrollTop = previousScroll
    }
    previousQuery = previousRows = ''
  }
  function close() {
    if (clear.isConnected) clear.click()
  }
  function render() {
    const query = field.value.trim().toLowerCase()
    if (!local || !query) return restoreList()
    const groups = searchGroups(query, workspaces.getSnapshot(), sessions.getSnapshot(), view.getSnapshot(), t, sorter.isPinned)
    const divider = findDividerWorkspaceId(groups.map(group => group.id), sorter.isPinned)
    const creatable = groups.map(group => startSession !== undefined && canCreate(group.id))
    const signature = JSON.stringify(groups) + '|' + creatable.map(flag => flag ? '1' : '0').join('')
    const changed = previousQuery !== query
    if (!changed && signature === previousRows) return
    const folded = new Set()
    if (!changed) for (const group of panel.children) {
      if (!group.open) folded.add(group.dataset.workspace)
    }
    const focused = panel.contains(document.activeElement) ? document.activeElement.dataset.key : undefined
    const nodes = document.createDocumentFragment()
    let refocus
    for (const [index, group] of groups.entries()) {
      const section = element('details')
      // Deliberately no data-row-key: native row decorators must ignore search copies.
      section.dataset.workspace = group.id
      if (group.id === divider) section.setAttribute(DIVIDER_ATTR, 'true')
      section.open = !folded.has(group.id)
      const summary = element('summary')
      summary.title = group.path || group.title
      summary.dataset.key = 'w:' + group.id
      if (focused === summary.dataset.key) refocus = summary
      summary.append(element('span', group.title), element('small', group.rows.length))
      const pin = element('button')
      pin.type = 'button'
      pin.className = PIN_CLASS
      pin.dataset.pinned = group.pinned ? '1' : '0'
      pin.dataset.key = 'p:' + group.id
      pin.title = pinLabel(group.pinned, lang)
      pin.setAttribute('aria-label', pin.title)
      pin.setAttribute('aria-pressed', String(group.pinned))
      if (focused === pin.dataset.key) refocus = pin
      pin.append(pinIcon(group.pinned))
      pin.onclick = event => {
        event.preventDefault()
        event.stopPropagation()
        sorter.togglePin(group.id).catch(error => console.warn('[workspace-sort] search pin failed:', error))
      }
      summary.append(pin)
      if (creatable[index]) {
        const createButton = element('button')
        createButton.type = 'button'
        createButton.className = 'dws-new'
        createButton.title = text.newSession
        createButton.setAttribute('aria-label', text.newSessionAria.replace('{name}', () => group.title))
        createButton.dataset.key = 'n:' + group.id
        if (focused === createButton.dataset.key) refocus = createButton
        createButton.append(newChatIcon())
        createButton.onclick = guard(event => {
          event.preventDefault()
          event.stopPropagation()
          startSession(group.id)
          close()
        })
        summary.append(createButton)
      }
      section.append(summary)
      if (!group.rows.length) section.append(element('p', text.empty))
      for (const row of group.rows) {
        const button = element('button')
        button.type = 'button'
        button.className = 'dws-session'
        button.title = row.title
        button.dataset.key = 's:' + row.id
        if (focused === button.dataset.key) refocus = button
        button.disabled = row.archived
        if (row.current) button.setAttribute('aria-current', 'true')
        button.append(element('span', row.title))
        if (row.archived) button.append(element('small', text.archived))
        else {
          if (row.pinned) button.append(element('small', text.pinned))
          if (row.running) button.append(element('small', text.running))
        }
        button.onclick = guard(() => {
          if (workspaces.getSnapshot().archivedSessionIds?.includes(row.id)) return
          openSession(row.id)
          close()
        })
        section.append(button)
      }
      nodes.append(section)
    }
    if (!groups.length) nodes.append(element('p', text.noMatch))
    if (!panel.isConnected) {
      previousScroll = list.scrollTop
      list.append(panel)
      list.dataset.dwsFiltered = ''
      for (const source of [workspaces, sessions, view, sorter]) unsubs.push(source.subscribe(guard(render)))
    }
    panel.replaceChildren(nodes)
    if (changed) list.scrollTop = 0
    refocus?.focus({ preventScroll: true })
    previousQuery = query
    previousRows = signature
  }
  function select(workspace, remember) {
    local = workspace
    chat.setAttribute('aria-pressed', String(!local))
    folder.setAttribute('aria-pressed', String(local))
    if (local) {
      if (!field.isConnected) {
        field.value = input.value
        transfer(input, '')
        input.before(field)
        input.dataset.dwsHidden = ''
      }
      render()
      field.focus({ preventScroll: true })
    } else {
      restoreList()
      if (field.isConnected) {
        field.remove()
        input.removeAttribute('data-dws-hidden')
        transfer(input, field.value)
      }
      input.focus({ preventScroll: true })
    }
    if (remember) {
      try { localStorage.setItem(MODE, local ? 'workspace' : 'chat') } catch { /* session-only */ }
    }
  }
  function escape(event) {
    if (event.key === 'Escape' && !event.isComposing) {
      event.stopPropagation()
      close()
    }
  }
  // Native outside-click dismissal treats the toolbar and the result list
  // as outside its search pill. Keep these interactions inside the search.
  for (const el of [bar, panel]) {
    el.onclick = event => event.stopPropagation()
    el.onkeydown = escape
  }
  chat.onclick = guard(() => select(false, true))
  folder.onclick = guard(() => select(true, true))
  field.oninput = guard(render)
  field.onkeydown = escape
  const focusLocal = () => { if (local) field.focus({ preventScroll: true }) }
  root.addEventListener('click', focusLocal)
  list.before(bar)
  let initial = false
  try { initial = localStorage.getItem(MODE) === 'workspace' } catch { /* default to chat */ }
  return {
    start: () => select(initial, false),
    refresh: () => guard(render)(),
    dispose() {
      root.removeEventListener('click', focusLocal)
      restoreList()
      bar.remove()
      field.remove()
      input.removeAttribute('data-dws-hidden')
    },
  }
}

// Called from the existing sidebar observer; no additional global observer.
function createSearch(ctx, sorter, lang, pinIcon, readStored) {
  let enabled = readStored(ENABLED) !== 'false'
  let active, field, style
  const uiWorkspace = ctx.uiWorkspace
  const access = new Map()
  const services = {
    workspaces: ctx.get('workspaces').list,
    sessions: ctx.get('sessions').list,
    t: ctx.locale.bind('workspace'),
    openSession: id => uiWorkspace.openSession(id),
    startSession: typeof uiWorkspace?.startSession === 'function'
      ? id => uiWorkspace.startSession(id)
      : undefined,
    canCreate: id => canCreate(id),
    lang, text: copy[lang], pinIcon, sorter,
  }
  /**
   * Re-render after a Workspace create grant changes. Deferred so a grant that
   * changes during render (whenAccess answers synchronously) cannot re-enter it.
   */
  function scheduleRefresh() {
    if (typeof queueMicrotask !== 'function') return
    queueMicrotask(() => {
      if (active !== undefined) active.refresh()
    })
  }
  /**
   * Whether this Workspace offers the native New Session action. This follows
   * the same session/create grant as the native row button, so a non-owner
   * without the grant never sees it and a grant change refreshes open results.
   * Without access metadata the Host still refuses the creation itself.
   */
  function canCreate(workspaceId) {
    if (services.startSession === undefined) return false
    let entry = access.get(workspaceId)
    if (entry !== undefined) return entry.allowed
    entry = { allowed: true, stop: undefined }
    access.set(workspaceId, entry)
    if (typeof uiWorkspace.whenAccess !== 'function') return true
    entry.allowed = false
    try {
      entry.stop = uiWorkspace.whenAccess(workspaceId, 'session/create', () => {
        entry.allowed = true
        scheduleRefresh()
        return () => {
          entry.allowed = false
          scheduleRefresh()
        }
      })
    } catch (error) {
      entry.allowed = true
    }
    return entry.allowed
  }
  function reset() {
    active?.dispose()
    field = active = undefined
    for (const entry of access.values()) entry.stop?.()
    access.clear()
  }
  function dispose() {
    reset()
    style?.remove()
    style = undefined
  }
  function guard(fn) {
    return (...args) => {
      try { fn(...args) } catch (error) {
        enabled = false
        dispose()
        console.warn('[workspace-sort] search disabled; native search restored:', error)
      }
    }
  }
  const sync = guard(() => {
    if (!enabled) return
    if (field?.isConnected && field.tabIndex === 0) return
    reset()
    const header = document.querySelector('[data-sidebar-workspace-header]')
    const input = header?.querySelector('input[type="text"]:not([data-dws-input])')
    if (!input || input.tabIndex !== 0 || input.nextElementSibling?.tagName !== 'BUTTON') return
    const list = header.parentElement.querySelector('[data-sidebar-list-area]')
    if (!list) return
    // DSH 0.2.2 returns the workspace view singleton from create(). Read only.
    const view = ctx.slots.entries('sidebar.workspaces')[0]?.store?.create?.()
    if (!view?.getSnapshot || !view.subscribe) return
    if (!style) {
      style = element('style', css)
      style.dataset.plugin = 'dsh-workspace-sort'
      document.head.append(style)
    }
    field = input
    active = mount(services, field, list, view, guard)
    active.start()
  })
  return {
    sync, dispose,
    get enabled() { return enabled },
    toggle() {
      enabled = !enabled
      try { localStorage.setItem(ENABLED, String(enabled)) } catch { /* page only */ }
      if (enabled) sync()
      else dispose()
    },
  }
}

exports.createSearch = createSearch
