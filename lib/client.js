window.__ModuleLoader__.load({
	id: "dsh-workspace-sort",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		// ── lib/order.cjs (shared pure ordering logic) ────────────────────
		{
			'use strict'

			/**
			 * Pure ordering logic for dsh-workspace-sort.
			 *
			 * This file is shared *verbatim* by the Node test suite and the browser
			 * bundle: `build.cjs` inlines it into `lib/client.js`. It must therefore stay
			 * dependency-free and CommonJS — `node --test` requires it directly, while the
			 * module-loader factory supplies its own `module`/`exports` pair.
			 *
			 * Vocabulary:
			 * - `workspaces`: the client Workspace projection items, each carrying
			 *   `workspaceId` and `sessionIds`, in current registry order.
			 * - `summaries`: Session summaries keyed by session id, carrying `id`,
			 *   `updatedAt`, `blank` and `origin`. `updatedAt` is the same value the
			 *   sidebar row displays (`max(createdAt, lastPromptAt)`).
			 * - `scores`: `workspaceId` -> newest eligible `updatedAt`, or `undefined`
			 *   when the workspace holds no eligible Session.
			 */

			/** Sessions from this origin stay hidden in the sidebar and never score. */
			const SUBAGENT_ORIGIN = 'subagent'

			/**
			 * Whether one Session summary may contribute activity to its workspace.
			 * @param summary - Session summary, possibly absent.
			 * @param archived - registry-global archived session ids.
			 * @param excludeBlank - whether blank Sessions are excluded.
			 * @returns whether the Session counts as workspace activity.
			 */
			function isEligible(summary, archived, excludeBlank) {
			  if (summary === undefined || summary === null) return false
			  if (summary.origin === SUBAGENT_ORIGIN) return false
			  if (archived.has(summary.id)) return false
			  if (excludeBlank && summary.blank === true) return false
			  return true
			}

			/**
			 * Newest eligible Session activity inside one workspace.
			 * @param sessionIds - the workspace's accounted Session ids.
			 * @param summaries - Session summaries keyed by session id.
			 * @param archived - registry-global archived session ids.
			 * @param excludeBlank - whether blank Sessions are excluded.
			 * @returns epoch ms, or undefined when no member Session is eligible.
			 */
			function scoreWorkspace(sessionIds, summaries, archived, excludeBlank) {
			  let score
			  for (const id of sessionIds) {
			    const summary = summaries[id]
			    if (!isEligible(summary, archived, excludeBlank)) continue
			    const at = typeof summary.updatedAt === 'number' && Number.isFinite(summary.updatedAt)
			      ? summary.updatedAt
			      : 0
			    if (score === undefined || at > score) score = at
			  }
			  return score
			}

			/**
			 * Score every workspace.
			 * @param workspaces - workspace projection items in current order.
			 * @param summaries - Session summaries keyed by session id.
			 * @param archivedIds - archived session ids, as an array or Set.
			 * @param options - `excludeBlank` defaults to true.
			 * @returns `workspaceId` -> score.
			 */
			function scoreAll(workspaces, summaries, archivedIds, options) {
			  const archived = archivedIds instanceof Set ? archivedIds : new Set(archivedIds ?? [])
			  const excludeBlank = options === undefined || options.excludeBlank !== false
			  const scores = {}
			  for (const workspace of workspaces) {
			    scores[workspace.workspaceId] = scoreWorkspace(
			      workspace.sessionIds ?? [],
			      summaries,
			      archived,
			      excludeBlank,
			    )
			  }
			  return scores
			}

			/**
			 * Stable descending sort by score. Workspaces without a score sink below every
			 * scored workspace; ties keep their incoming relative order.
			 * @param entries - `{ workspaceId, score }` in incoming order.
			 * @returns workspace ids, pinned-group-agnostic.
			 */
			function sortByScore(entries) {
			  return entries
			    .map((entry, index) => ({ workspaceId: entry.workspaceId, score: entry.score, index }))
			    .sort((left, right) => {
			      if (left.score === undefined && right.score === undefined) return left.index - right.index
			      if (left.score === undefined) return 1
			      if (right.score === undefined) return -1
			      if (left.score !== right.score) return right.score - left.score
			      return left.index - right.index
			    })
			    .map((entry) => entry.workspaceId)
			}

			/**
			 * Complete desired workspace order: the pinned group first, then the ordinary
			 * group, each sorted by score inside itself. Pinned ids that are not current
			 * workspaces are ignored, so a stale pin never injects a phantom row.
			 * @param workspaces - workspace projection items in current order.
			 * @param scores - `workspaceId` -> score.
			 * @param pinned - pinned workspace ids.
			 * @returns the complete desired order of workspace ids.
			 */
			function computeOrder(workspaces, scores, pinned) {
			  const pinnedSet = new Set(pinned ?? [])
			  const pinnedGroup = []
			  const ordinaryGroup = []
			  for (const workspace of workspaces) {
			    const entry = { workspaceId: workspace.workspaceId, score: scores[workspace.workspaceId] }
			    if (pinnedSet.has(workspace.workspaceId)) pinnedGroup.push(entry)
			    else ordinaryGroup.push(entry)
			  }
			  return [...sortByScore(pinnedGroup), ...sortByScore(ordinaryGroup)]
			}

			/**
			 * Whether any workspace score differs between two score maps.
			 * @param previous - earlier `workspaceId` -> score map.
			 * @param current - later `workspaceId` -> score map.
			 * @returns whether the user's activity changed any score.
			 */
			function scoresChanged(previous, current) {
			  const left = previous ?? {}
			  const right = current ?? {}
			  const keys = new Set([...Object.keys(left), ...Object.keys(right)])
			  for (const key of keys) if (left[key] !== right[key]) return true
			  return false
			}

			/**
			 * Stable partition: pinned workspaces first, everything else after, both
			 * keeping their current relative order.
			 *
			 * This is the `manual` mode's ordering. Pinning is an explicit user
			 * instruction, so it must still visibly move a workspace while automatic
			 * time-based sorting is off; unpinning returns the workspace to its position
			 * among the ordinary rows rather than inventing a new one.
			 *
			 * @param ids - current workspace order.
			 * @param pinned - pinned workspace ids.
			 * @returns the partitioned order.
			 */
			function partitionByPin(ids, pinned) {
			  const pinnedSet = new Set(pinned ?? [])
			  const head = []
			  const tail = []
			  for (const id of ids) (pinnedSet.has(id) ? head : tail).push(id)
			  return [...head, ...tail]
			}

			/**
			 * Desired order for one mode.
			 *
			 * `updated` sorts both groups by score; `manual` only partitions by pin, so a
			 * user's drags survive untouched. `manual` is the default and the safe
			 * fallback for an unknown mode.
			 *
			 * @param workspaces - workspace projection items in current order.
			 * @param scores - `workspaceId` -> score.
			 * @param pinned - pinned workspace ids.
			 * @param mode - `updated` or `manual`.
			 * @returns the complete desired order of workspace ids.
			 */
			function orderFor(workspaces, scores, pinned, mode) {
			  if (mode === 'updated') return computeOrder(workspaces, scores, pinned)
			  return partitionByPin(
			    workspaces.map((workspace) => workspace.workspaceId),
			    pinned,
			  )
			}

			/**
			 * Whether two id lists are identical in order.
			 * @param left - first order.
			 * @param right - second order.
			 * @returns whether the orders match exactly.
			 */
			function sameOrder(left, right) {
			  if (left.length !== right.length) return false
			  for (let index = 0; index < left.length; index += 1) {
			    if (left[index] !== right[index]) return false
			  }
			  return true
			}

			/**
			 * Minimal DOM-insertBefore-like moves turning `current` into `next`.
			 *
			 * Each returned move maps onto the documented
			 * `workspaces.insertBefore(workspaceId, beforeWorkspaceId)` client call. Ids in
			 * `next` that `current` does not hold are ignored; ids missing from `next` keep
			 * their relative current position at the end, so an incomplete computed order
			 * can never drop a workspace.
			 *
			 * @param current - current workspace order.
			 * @param next - desired workspace order.
			 * @returns the ordered list of moves to apply.
			 */
			function minimalMoves(current, next) {
			  const present = new Set(current)
			  const target = next.filter((id) => present.has(id))
			  for (const id of current) if (!target.includes(id)) target.push(id)
			  const work = [...current]
			  const moves = []
			  for (let index = 0; index < target.length; index += 1) {
			    const id = target[index]
			    if (work[index] === id) continue
			    const from = work.indexOf(id)
			    const anchor = work[index]
			    if (from === -1 || anchor === undefined) continue
			    work.splice(from, 1)
			    work.splice(index, 0, id)
			    moves.push({ workspaceId: id, beforeWorkspaceId: anchor })
			  }
			  return moves
			}

			/**
			 * Whether the current order violates the pinned partition constraint.
			 *
			 * Pinned workspaces must always precede all unpinned workspaces. If any
			 * unpinned workspace appears before a pinned workspace, the partition is
			 * violated (for example, when a newly created workspace is prepended to the
			 * top by the platform).
			 *
			 * @param ids - current workspace ids in displayed order.
			 * @param pinned - pinned workspace ids.
			 * @returns whether any unpinned workspace appears before a pinned workspace.
			 */
			function hasPartitionViolation(ids, pinned) {
			  if (!Array.isArray(ids) || !Array.isArray(pinned) || pinned.length === 0) return false
			  const pinnedSet = new Set(pinned)
			  let seenUnpinned = false
			  for (const id of ids) {
			    if (pinnedSet.has(id)) {
			      if (seenUnpinned) return true
			    } else {
			      seenUnpinned = true
			    }
			  }
			  return false
			}

			exports.SUBAGENT_ORIGIN = SUBAGENT_ORIGIN
			exports.isEligible = isEligible
			exports.scoreWorkspace = scoreWorkspace
			exports.scoreAll = scoreAll
			exports.computeOrder = computeOrder
			exports.scoresChanged = scoresChanged
			exports.partitionByPin = partitionByPin
			exports.hasPartitionViolation = hasPartitionViolation
			exports.orderFor = orderFor
			exports.sameOrder = sameOrder
			exports.minimalMoves = minimalMoves
		}

		// ── lib/menu.cjs (shared pure UI decisions) ───────────────────────
		{
			'use strict'

			/**
			 * Pure UI decision helpers for dsh-workspace-sort.
			 *
			 * The browser half is deliberately thin: everything that can be decided
			 * without touching the DOM is decided here, where it is unit-testable. The
			 * shipping DOM wiring then only locates nodes, calls these helpers, and
			 * applies the result.
			 *
			 * Shared verbatim by the Node test suite and the browser bundle (inlined by
			 * `build.cjs`), so it stays dependency-free CommonJS.
			 */

			/**
			 * Stable suffix of the view-options menu card's CSS-module class.
			 *
			 * The prefix is a build-time hash (`_9lTDKa_viewOptionsMenu` in the shipped
			 * 0.2.0-rc.2 build) that changes between releases, so only this suffix may be
			 * matched: `[class*="_viewOptionsMenu"]`.
			 */
			const VIEW_OPTIONS_CLASS_SUFFIX = '_viewOptionsMenu'

			/** Attribute marking a node this plugin injected into the menu. */
			const INJECTED_ATTR = 'data-dsh-ws-sort'

			/** Attribute marking an injected workspace-row pin button. */
			const PIN_ATTR = 'data-dsh-ws-pin'

			/** Attribute marking the first unpinned workspace row when preceded by pinned rows. */
			const DIVIDER_ATTR = 'data-dsh-ws-divider'

			/** Class carried by an injected pin button, for the plugin's own stylesheet. */
			const PIN_CLASS = 'dsh-ws-pin'

			/** Workspace-row key prefix on the row element (`workspace:<workspaceId>`). */
			const WORKSPACE_ROW_PREFIX = 'workspace:'

			/** localStorage key holding the sidebar's persisted view state. */
			const VIEW_STATE_KEY = 'dsh.workspace.view.v5'

			/** Grouping modes whose tree renders workspace rows. */
			const GROUPED_MODES = ['workspace', 'workspace-tree']

			/** Sorter modes accepted from the host. */
			const SORT_MODES = ['manual', 'updated']

			/**
			 * Whether the 「工作区排序方式」 group belongs in the menu.
			 *
			 * Workspace rows exist only in the two grouped modes; the flat list has no
			 * workspace group to order, so the control is hidden there.
			 *
			 * @param groupBy - current grouping mode.
			 * @returns whether to inject the group.
			 */
			function shouldShowWorkspaceSort(groupBy) {
			  return GROUPED_MODES.includes(groupBy)
			}

			/**
			 * Read the grouping mode out of a persisted view-state payload.
			 * @param raw - raw localStorage string.
			 * @returns the grouping mode, or undefined when absent or unparsable.
			 */
			function readGroupBy(raw) {
			  if (typeof raw !== 'string' || raw === '') return undefined
			  try {
			    const parsed = JSON.parse(raw)
			    if (parsed === null || typeof parsed !== 'object') return undefined
			    return typeof parsed.groupBy === 'string' ? parsed.groupBy : undefined
			  } catch {
			    return undefined
			  }
			}

			/**
			 * Extract the workspace id from a row's `data-row-key`.
			 *
			 * The ungrouped bucket is a derived group whose key carries an empty suffix,
			 * so an empty result means "not a real workspace" and must never be pinned.
			 *
			 * @param rowKey - the row element's `data-row-key` value.
			 * @returns the workspace id, or undefined when the row is not a workspace.
			 */
			function workspaceIdFromRowKey(rowKey) {
			  if (typeof rowKey !== 'string') return undefined
			  if (!rowKey.startsWith(WORKSPACE_ROW_PREFIX)) return undefined
			  const id = rowKey.slice(WORKSPACE_ROW_PREFIX.length)
			  return id === '' ? undefined : id
			}

			/**
			 * Clamp a popup position into the viewport.
			 *
			 * @param point - `{ x, y }` desired top-left in client coordinates.
			 * @param size - `{ width, height }` popup size.
			 * @param viewport - `{ width, height }` viewport size.
			 * @param margin - minimum gap kept from every edge.
			 * @returns the clamped `{ x, y }`.
			 */
			function clampMenuPosition(point, size, viewport, margin) {
			  const gap = typeof margin === 'number' ? margin : 8
			  const maxX = Math.max(gap, viewport.width - size.width - gap)
			  const maxY = Math.max(gap, viewport.height - size.height - gap)
			  return {
			    x: Math.min(Math.max(point.x, gap), maxX),
			    y: Math.min(Math.max(point.y, gap), maxY),
			  }
			}

			/**
			 * Resolve the UI language from a BCP-47 tag.
			 * @param tag - navigator language, possibly absent.
			 * @returns 'zh' or 'en'.
			 */
			function resolveLanguage(tag) {
			  return typeof tag === 'string' && tag.toLowerCase().startsWith('zh') ? 'zh' : 'en'
			}

			/** The path for an unpinned (slanted) workspace pin icon. */
			const PIN_PATH_SLANTED =
			  'M9.5 1.5 14.5 6.5 12.6 7.1 10.6 9.1 10.9 11.6 9.9 12.6 6.4 9.1 2.6 13.4 2.3 13.1 6.4 7.4 2.9 3.9 3.9 2.9 6.4 3.2 8.4 1.2 Z'

			/** The path for a pinned (upright with a flat base and centered needle) workspace pin icon. */
			const PIN_PATH_UPRIGHT =
			  'M4 2h8v1.5L10.5 5l2 4v1.5H8.5L8 15l-.5-4.5H3.5V9l2-4L4 3.5Z'

			/**
			 * Return the SVG path for the pin icon based on pinned state.
			 * @param pinned - whether the workspace is pinned.
			 * @returns the SVG path data.
			 */
			function pinPath(pinned) {
			  return pinned ? PIN_PATH_UPRIGHT : PIN_PATH_SLANTED
			}

			/**
			 * The stylesheet for the injected pin buttons.
			 *
			 * The pin is normally injected into the row's action container, which the
			 * shipped stylesheet keeps `display:none` until the row is hovered (or its menu
			 * is open) — so inside that container the pin inherits the native reveal for
			 * free. The opacity rule below is for the fallback placement (a row whose
			 * action container could not be found), where the pin sits directly in the row
			 * and needs its own hover reveal, and for keyboard focus, which `:hover` alone
			 * would not cover. Colors come from the theme tokens the shipped rows use, with
			 * hard-coded fallbacks for a theme that lacks them.
			 *
			 * @returns the CSS text.
			 */
			function pinStylesheet() {
			  return [
			    `.${PIN_CLASS}{display:inline-flex;align-items:center;justify-content:center;`,
			    'box-sizing:border-box;width:20px;height:20px;padding:0;border:0;background:transparent;',
			    'color:var(--dsw-alias-label-tertiary,#9a9a9a);border-radius:var(--dsw-radius-sm,4px);',
			    'cursor:pointer;opacity:0;flex:none;transition:opacity .12s ease}',
			    `.${PIN_CLASS}:focus-visible{opacity:1;outline:1px solid var(--dsw-alias-border-focus,#4c8dff)}`,
			    `[data-row-key]:hover .${PIN_CLASS}{opacity:1}`,
			    `.${PIN_CLASS}:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.18))}`,
			    `.${PIN_CLASS}[data-pinned="1"]{opacity:1;color:var(--dsw-alias-state-business-primary,#4c8dff)}`,
			    `.${PIN_CLASS}[data-pinned="1"] svg path{fill:currentColor}`,
			    `.${PIN_CLASS}[data-pinned="0"] svg path{fill:none}`,
			    `[${DIVIDER_ATTR}="true"]{position:relative;margin-top:8px}`,
			    `[${DIVIDER_ATTR}="true"]::before{content:"";position:absolute;top:-4px;left:8px;right:8px;height:1px;background:currentColor;opacity:.35;pointer-events:none}`,
			    `@media (prefers-reduced-motion: reduce){.${PIN_CLASS}{transition:none}}`,
			  ].join('')
			}

			/**
			 * The accessible name and tooltip for one pin button.
			 * @param pinned - whether the workspace is pinned.
			 * @param language - 'zh' or 'en'.
			 * @returns the label text.
			 */
			function pinLabel(pinned, language) {
			  const text = rowMenuText(language)
			  return pinned ? text.unpin : text.pin
			}

			/** Row-menu copy, so the right-click menu follows the interface language. */
			const ROW_MENU_TEXT = {
			  zh: {
			    pin: '置顶此工作区',
			    unpin: '取消置顶',
			    sortByTime: '按最近更新排序',
			    pinFailed: '置顶失败',
			  },
			  en: {
			    pin: 'Pin this workspace',
			    unpin: 'Unpin this workspace',
			    sortByTime: 'Sort by most recent',
			    pinFailed: 'Could not pin the workspace',
			  },
			}

			/**
			 * Row-menu copy for one language.
			 * @param language - 'zh' or 'en'.
			 * @returns the copy table.
			 */
			function rowMenuText(language) {
			  return ROW_MENU_TEXT[language] ?? ROW_MENU_TEXT.en
			}

			/**
			 * View-options group label, by language.
			 *
			 * The two option rows reuse the shipped 手动排序 / 最近更新 nodes as templates,
			 * so their wording follows the interface language automatically; only this
			 * new group heading needs its own copy.
			 */
			const VIEW_TEXT = {
			  zh: { orderLabel: '工作区排序方式' },
			  en: { orderLabel: 'Workspace order' },
			}

			/**
			 * View-options copy for one language.
			 * @param language - 'zh' or 'en'.
			 * @returns the copy table.
			 */
			function viewText(language) {
			  return VIEW_TEXT[language] ?? VIEW_TEXT.en
			}

			/**
			 * Copy for the footer panel, which is the officially-slotted fallback surface
			 * for everything the DOM augmentations do.
			 */
			const PANEL_TEXT = {
			  zh: {
			    title: '工作区排序',
			    open: '工作区排序',
			    close: '关闭',
			    modeLabel: '工作区排序方式',
			    workspaceSearch: '启用工作区搜索',
			    manual: '手动排序',
			    updated: '最近更新',
			    pinColumn: '置顶',
			    unpinned: '未置顶工作区',
			    pinnedGroup: '已置顶',
			    empty: '暂无工作区',
			    sortNow: '立即排序',
			  },
			  en: {
			    title: 'Workspace order',
			    open: 'Workspace order',
			    close: 'Close',
			    modeLabel: 'Workspace order',
			    workspaceSearch: 'Workspace search',
			    manual: 'Manual order',
			    updated: 'Most recent',
			    pinColumn: 'Pinned',
			    unpinned: 'Not pinned',
			    pinnedGroup: 'Pinned',
			    empty: 'No workspaces',
			    sortNow: 'Sort now',
			  },
			}

			/**
			 * Panel copy for one language.
			 * @param language - 'zh' or 'en'.
			 * @returns the copy table.
			 */
			function panelText(language) {
			  return PANEL_TEXT[language] ?? PANEL_TEXT.en
			}

			/**
			 * Build the right-click menu entries for one workspace.
			 * @param options - pinned state and copy.
			 * @returns the entry list.
			 */
			function rowMenuEntries(options) {
			  const { pinned, text } = options
			  return [
			    { id: pinned ? 'unpin' : 'pin', label: pinned ? text.unpin : text.pin },
			    { id: 'sort-by-time', label: text.sortByTime },
			  ]
			}

			/**
			 * Identify the workspace id that should carry the divider between pinned and
			 * unpinned workspaces.
			 *
			 * A divider is only placed when there is at least one pinned workspace and at
			 * least one unpinned workspace, and attaches to the first unpinned workspace in
			 * rendered order.
			 *
			 * @param workspaceIds - workspace ids in their rendered order.
			 * @param isPinned - predicate returning whether an id is pinned.
			 * @returns the id of the first unpinned workspace preceded by a pinned workspace, or undefined.
			 */
			function findDividerWorkspaceId(workspaceIds, isPinned) {
			  if (!Array.isArray(workspaceIds) || typeof isPinned !== 'function') return undefined
			  let hasPinned = false
			  for (const id of workspaceIds) {
			    if (isPinned(id)) {
			      hasPinned = true
			    } else if (hasPinned) {
			      return id
			    }
			  }
			  return undefined
			}

			// Theme variables resolve on the open surface, so changing themes needs no JS refresh.
			function menuStylesheet() {
			  return `
			    .dsh-ws-surface {
			      position: fixed;
			      z-index: 2147483000;
			      box-sizing: border-box;
			      min-width: 192px;
			      padding: 5px;
			      border-radius: var(--dsw-radius-lg, 12px);
			      color: var(--dsw-alias-label-primary, CanvasText);
			      background: var(--dsw-specific-menu, var(--dsw-menu-surface-fill, var(--dsw-alias-bg-layer-2, Canvas)));
			      backdrop-filter: var(--dsw-menu-backdrop-filter, none);
			      box-shadow: var(--dsw-elevation-panel, var(--dsw-shadow-lv3, none));
			      font-size: 13px;
			      line-height: 20px;
			      user-select: none;
			    }
			    .dsh-ws-surface button {
			      display: flex;
			      align-items: center;
			      justify-content: space-between;
			      gap: 10px;
			      width: 100%;
			      min-height: 30px;
			      padding: 5px 9px;
			      border: 0;
			      border-radius: var(--dsw-radius-md, 7px);
			      background: transparent;
			      color: inherit;
			      font: inherit;
			      text-align: start;
			      cursor: pointer;
			    }
			    .dsh-ws-surface button:is(:hover, :focus-visible) {
			      background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, currentColor 7%, transparent));
			    }
			    .dsh-ws-surface button:active {
			      background: var(--dsw-alias-interactive-bg-active, color-mix(in srgb, currentColor 12%, transparent));
			    }
			    .dsh-ws-surface button[aria-pressed="true"]::after {
			      content: '';
			      width: 4px;
			      height: 9px;
			      margin-inline-end: 3px;
			      border: solid currentColor;
			      border-width: 0 1.5px 1.5px 0;
			      transform: translateY(-1px) rotate(45deg);
			    }
			    .dsh-ws-surface .dsh-ws-label {
			      padding: 2px 9px;
			      font-size: 12px;
			      line-height: 18px;
			      color: var(--dsw-alias-label-secondary, inherit);
			      overflow: hidden;
			      text-overflow: ellipsis;
			      white-space: nowrap;
			    }
			    .dsh-ws-surface [role="separator"] {
			      height: 1px;
			      margin: 4px 0;
			      background: var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 10%, transparent));
			    }
			  `
			}

			exports.menuStylesheet = menuStylesheet
			exports.VIEW_OPTIONS_CLASS_SUFFIX = VIEW_OPTIONS_CLASS_SUFFIX
			exports.INJECTED_ATTR = INJECTED_ATTR
			exports.PIN_ATTR = PIN_ATTR
			exports.DIVIDER_ATTR = DIVIDER_ATTR
			exports.PIN_CLASS = PIN_CLASS
			exports.WORKSPACE_ROW_PREFIX = WORKSPACE_ROW_PREFIX
			exports.VIEW_STATE_KEY = VIEW_STATE_KEY
			exports.GROUPED_MODES = GROUPED_MODES
			exports.SORT_MODES = SORT_MODES
			exports.shouldShowWorkspaceSort = shouldShowWorkspaceSort
			exports.readGroupBy = readGroupBy
			exports.workspaceIdFromRowKey = workspaceIdFromRowKey
			exports.clampMenuPosition = clampMenuPosition
			exports.resolveLanguage = resolveLanguage
			exports.pinStylesheet = pinStylesheet
			exports.pinLabel = pinLabel
			exports.rowMenuText = rowMenuText
			exports.rowMenuEntries = rowMenuEntries
			exports.viewText = viewText
			exports.panelText = panelText
			exports.findDividerWorkspaceId = findDividerWorkspaceId
			exports.PIN_PATH_SLANTED = PIN_PATH_SLANTED
			exports.PIN_PATH_UPRIGHT = PIN_PATH_UPRIGHT
			exports.pinPath = pinPath
		}

		// ── lib/search.cjs (read-only workspace projection) ───────────────
		{
			'use strict'

			// Only follow membership from the workspace registry. No title/content
			// search, and no dependence on how many rows the native tree mounted.
			function searchGroups(value, registry, sessions, view, t, isPinned) {
			  const query = value.trim().toLowerCase()
			  if (!query) return []
			  const archived = new Set(registry.archivedSessionIds)
			  const pins = new Set(registry.pinnedSessionIds)
			  const groups = []
			  for (const workspace of registry.items ?? []) {
			    const title = workspace.title === 'default-workspace' ? t('workspace.defaultName') : workspace.title ?? ''
			    if (!title.toLowerCase().includes(query)) continue
			    const rows = []
			    for (const id of new Set(workspace.sessionIds ?? [])) {
			      const item = sessions.byId[id]
			      if (!item || item.blank || item.origin === 'subagent') continue
			      const archivedRow = archived.has(id)
			      if (view.archivedFilter === 'only' ? !archivedRow : archivedRow && view.archivedFilter !== 'show') continue
			      rows.push({ id, title: item.title?.trim() || t('session.untitled'), updated: item.updatedAt,
			        archived: archivedRow, pinned: !archivedRow && pins.has(id), running: item.running,
			        current: item.retainedBy?.mainView > 0 })
			    }
			    if (!rows.length && view.archivedFilter === 'only') continue
			    // Native order: pins first; within each partition respect manual
			    // positions, then append newly arrived sessions by recency.
			    const manual = view.orderBy === 'manual'
			    const saved = manual ? view.sessionOrderByAccount?.[workspace.workspaceId] ?? [] : []
			    const rank = new Map(saved.map((id, i) => [id, i]))
			    if (manual) registry.pinnedSessionIds?.forEach((id, i) => {
			      if (!archived.has(id) && !rank.has(id)) rank.set(id, i - registry.pinnedSessionIds.length)
			    })
			    const order = row => rank.get(row.id) ?? (manual && row.archived ? saved.length + 1 : saved.length)
			    rows.sort((a, b) => b.pinned - a.pinned || order(a) - order(b) || b.updated - a.updated ||
			      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
			    // Never re-sort workspaces here: registry order also reflects manual drags.
			    groups.push({ id: workspace.workspaceId, title, path: workspace.path, pinned: isPinned(workspace.workspaceId), rows })
			  }
			  return groups
			}

			exports.searchGroups = searchGroups
		}

		// ── lib/search-ui.cjs (sidebar search) ────────────────────────────
		{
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
		}

		// ── lib/client.src.js (browser half) ──────────────────────────────
		{
			/* ── dsh-workspace-sort: browser half ──────────────────────────────────────
			 *
			 * Inlined by build.cjs directly after lib/order.cjs, inside the module-loader
			 * factory, so `exports` already carries the pure ordering helpers and
			 * `require` resolves against the frozen platform module table. No imports, no
			 * JSX, no build toolchain: this file is the shipping artifact's source.
			 *
			 * The browser half is the only place that can see the Session list exactly as
			 * the sidebar renders it (same `updatedAt` the row displays), so it computes
			 * the order and applies it through the documented
			 * `workspaces.insertBefore` client call. The host half owns only the durable
			 * plugin state (sort mode + pinned ids).
			 * ------------------------------------------------------------------------- */

			const {
			  orderFor,
			  scoreAll,
			  scoresChanged,
			  sameOrder,
			  minimalMoves,
			  hasPartitionViolation,
			  INJECTED_ATTR,
			  PIN_ATTR,
			  PIN_PATH_SLANTED,
			  PIN_PATH_UPRIGHT,
			  DIVIDER_ATTR,
			  PIN_CLASS,
			  VIEW_OPTIONS_CLASS_SUFFIX,
			  VIEW_STATE_KEY,
			  clampMenuPosition,
			  findDividerWorkspaceId,
			  menuStylesheet,
			  panelText,
			  pinLabel,
			  pinPath,
			  pinStylesheet,
			  readGroupBy,
			  resolveLanguage,
			  rowMenuEntries,
			  rowMenuText,
			  shouldShowWorkspaceSort,
			  viewText,
			  workspaceIdFromRowKey,
			} = exports

			/** Host route base serving the durable plugin state. */
			const API_BASE = '/workspace-sort/api'

			/** Activity settles before a reorder, so a burst of turns costs one write. */
			const DEBOUNCE_MS = 1500

			/**
			 * How often the durable host state is re-read.
			 *
			 * The menu is the only writer, and it adopts each response immediately, so
			 * this poll exists for out-of-band changes only: a hand-edited `state.json`, a
			 * second window, or another surface. It is one small loopback request, and it
			 * can never reorder on its own — `adopt` reports a change only when the mode
			 * or the pin set actually differs.
			 */
			const POLL_INTERVAL_MS = 15000

			/**
			 * POST one host route and unwrap its `{ ok, value }` envelope.
			 * @param method - route name after the base path.
			 * @param body - JSON request body.
			 * @returns the route's value.
			 */
			async function callHost(method, body) {
			  const response = await fetch(`${API_BASE}/${method}`, {
			    method: 'POST',
			    headers: { 'content-type': 'application/json' },
			    credentials: 'same-origin',
			    body: JSON.stringify(body === undefined ? {} : body),
			  })
			  const payload = await response.json().catch(() => undefined)
			  if (payload === undefined || payload.ok !== true) {
			    throw new Error(`workspace-sort: ${method} failed (HTTP ${response.status})`)
			  }
			  return payload.value
			}

			/**
			 * A minimal snapshot store matching the client-store contract, so the slot
			 * framework's hook seat can subscribe to it.
			 *
			 * `getSnapshot` must return a referentially stable value between changes —
			 * React compares snapshots by identity on every render — so the cached object
			 * is rebuilt only when something actually changed.
			 *
			 * @param build - produces the current value from scratch.
			 * @param subscribeTo - registers a listener fired on any underlying change.
			 * @returns the store.
			 */
			function createSnapshotStore(build, subscribeTo) {
			  let cache
			  let dirty = true
			  const listeners = new Set()
			  const flush = () => {
			    dirty = true
			    for (const listener of [...listeners]) {
			      try {
			        listener()
			      } catch (error) {
			        console.error('[workspace-sort] store listener failed:', error)
			      }
			    }
			  }
			  if (typeof subscribeTo === 'function') subscribeTo(flush)
			  return {
			    getSnapshot() {
			      if (dirty) {
			        cache = build()
			        dirty = false
			      }
			      return cache
			    },
			    subscribe(listener) {
			      listeners.add(listener)
			      return () => {
			        listeners.delete(listener)
			      }
			    },
			  }
			}

			/**
			 * Build the sorter bound to one client context.
			 * @param ctx - client Cordis context carrying `sessions` and `workspaces`.
			 * @returns the sorter handle used by this file's UI half.
			 */
			function createSorter(ctx) {
			  const sessions = ctx.get('sessions')
			  const workspaces = ctx.get('workspaces')
			  if (sessions === undefined || workspaces === undefined) {
			    throw new Error('workspace-sort: the sessions and workspaces services are required')
			  }

			  const state = {
			    mode: 'manual',
			    pinned: [],
			    ready: false,
			    applying: false,
			    pending: false,
			    panelOpen: false,
			    timer: undefined,
			    lastScores: {},
			  }
			  const listeners = new Set()

			  const emit = () => {
			    for (const listener of [...listeners]) {
			      try {
			        listener()
			      } catch (error) {
			        console.error('[workspace-sort] listener failed:', error)
			      }
			    }
			  }

			  /** Workspace rows in current registry order. */
			  const readWorkspaces = () => {
			    const snapshot = workspaces.list.getSnapshot()
			    return (snapshot.items ?? []).map((item) => ({
			      workspaceId: item.workspaceId,
			      sessionIds: item.sessionIds ?? [],
			    }))
			  }

			  /** Session summaries keyed by session id — the sidebar's own source. */
			  const readSummaries = () => sessions.list.getSnapshot().byId ?? {}

			  /** Registry-global archived session ids. */
			  const readArchived = () => workspaces.list.getSnapshot().archivedSessionIds ?? []

			  const schedule = () => {
			    if (state.timer !== undefined) clearTimeout(state.timer)
			    state.timer = setTimeout(() => {
			      state.timer = undefined
			      void tick()
			    }, DEBOUNCE_MS)
			  }

			  /**
			   * Recompute and apply the desired order.
			   *
			   * The automatic path (`force` unset) only runs in `updated` mode and is
			   * gated on the sort key actually having moved: a pure manual drag changes
			   * the order without changing any score, so it is deliberately left alone.
			   * The explicit path (`force`) runs after a pin, an unpin, a mode change or
			   * "sort now" — all direct user instructions that must take effect even while
			   * automatic sorting is off.
			   *
			   * @param force - whether this is an explicit user instruction.
			   */
			  async function tick(force) {
			    if (!state.ready) return
			    if (state.applying) {
			      state.pending = true
			      return
			    }
			    const list = readWorkspaces()
			    if (list.length < 2) return
			    const current = list.map((workspace) => workspace.workspaceId)
			    const partitionViolated = hasPartitionViolation(current, state.pinned)
			    if (state.mode !== 'updated' && force !== true && !partitionViolated) return
			    const scores = scoreAll(list, readSummaries(), readArchived(), { excludeBlank: true })
			    const next = orderFor(list, scores, state.pinned, state.mode)
			    if (sameOrder(current, next)) {
			      state.lastScores = scores
			      return
			    }
			    if (force !== true && !partitionViolated && !scoresChanged(state.lastScores, scores)) return
			    const moves = minimalMoves(current, next)
			    if (moves.length === 0) {
			      state.lastScores = scores
			      return
			    }
			    state.applying = true
			    try {
			      for (const move of moves) {
			        await workspaces.insertBefore(move.workspaceId, move.beforeWorkspaceId)
			      }
			      state.lastScores = scores
			      emit()
			    } catch (error) {
			      console.warn('[workspace-sort] reorder failed:', error)
			    } finally {
			      state.applying = false
			      if (state.pending) {
			        state.pending = false
			        schedule()
			      }
			    }
			  }

			  /**
			   * Adopt one host state payload.
			   *
			   * Reports a change only when the mode or the pin set actually differs, so a
			   * poll can never masquerade as user activity and re-sort a manual drag.
			   *
			   * @param value - host state payload.
			   * @returns whether the adopted state differs from what was already known.
			   */
			  function adopt(value) {
			    if (value === undefined || value === null) return false
			    const mode =
			      value.sortMode === 'manual' || value.sortMode === 'updated' ? value.sortMode : state.mode
			    const pinned = Array.isArray(value.pinned)
			      ? value.pinned.filter((id) => typeof id === 'string')
			      : state.pinned
			    const first = !state.ready
			    const changed = mode !== state.mode || !sameOrder(pinned, state.pinned)
			    state.mode = mode
			    state.pinned = pinned
			    state.ready = true
			    if (first || changed) state.lastScores = {}
			    if (first || changed) emit()
			    return first || changed
			  }

			  /**
			   * Re-read the durable state from the host half.
			   * @returns whether the state changed.
			   */
			  async function refresh() {
			    return adopt(await callHost('state'))
			  }

			  /** Re-read and apply, containing failures (a poll must never throw). */
			  async function converge() {
			    try {
			      if (await refresh()) await tick(true)
			    } catch (error) {
			      console.warn('[workspace-sort] host state refresh failed:', error)
			    }
			  }

			  /** Switch the workspace sort mode. */
			  async function setMode(mode) {
			    if (mode !== 'manual' && mode !== 'updated') return
			    adopt(await callHost('sortMode', { mode }))
			    await tick(true)
			  }

			  const setPinned = async (method, workspaceId) => {
			    const prevPinned = state.pinned
			    const nextPinned =
			      method === 'pin'
			        ? [workspaceId, ...state.pinned.filter((id) => id !== workspaceId)]
			        : state.pinned.filter((id) => id !== workspaceId)
			    if (!sameOrder(state.pinned, nextPinned)) {
			      state.pinned = nextPinned
			      emit()
			    }
			    try {
			      const [hostState] = await Promise.all([
			        callHost(method, { workspaceId }),
			        tick(true),
			      ])
			      adopt(hostState)
			      emit()
			    } catch (error) {
			      state.pinned = prevPinned
			      emit()
			      throw error
			    }
			  }

			  /** Start the out-of-band convergence poll, when the environment has timers. */
			  function startPoll() {
			    if (typeof setInterval !== 'function') return undefined
			    const id = setInterval(() => {
			      void converge()
			    }, POLL_INTERVAL_MS)
			    return () => {
			      if (typeof clearInterval === 'function') clearInterval(id)
			    }
			  }

			  /** Re-read whenever the window regains focus, when the environment has one. */
			  function startFocusWatch() {
			    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
			      return undefined
			    }
			    const onFocus = () => {
			      void converge()
			    }
			    window.addEventListener('focus', onFocus)
			    return () => window.removeEventListener('focus', onFocus)
			  }

			  const api = {
			    state,
			    /** @param listener - called after any state change. */
			    subscribe(listener) {
			      listeners.add(listener)
			      return () => {
			        listeners.delete(listener)
			      }
			    },
			    start() {
			      ctx.effect(() => sessions.list.subscribe(() => schedule()), 'workspace-sort: session activity')
			      ctx.effect(
			        () =>
			          workspaces.list.subscribe(() => {
			            // Workspace additions/removals should reconcile immediately rather
			            // than waiting for debounced session activity.
			            void tick()
			          }),
			        'workspace-sort: workspace changes',
			      )
			      const stopPoll = startPoll()
			      if (stopPoll !== undefined) ctx.effect(() => stopPoll, 'workspace-sort: host state poll')
			      const stopFocus = startFocusWatch()
			      if (stopFocus !== undefined) {
			        ctx.effect(() => stopFocus, 'workspace-sort: host state focus watch')
			      }
			      converge()
			    },
			    schedule,
			    refresh,
			    converge,
			    setMode,
			    pin: (workspaceId) => setPinned('pin', workspaceId),
			    unpin: (workspaceId) => setPinned('unpin', workspaceId),
			    /** Toggle one workspace's pinned state. */
			    togglePin: (workspaceId) =>
			      setPinned(state.pinned.includes(workspaceId) ? 'unpin' : 'pin', workspaceId),
			    /** Whether one workspace is currently pinned. */
			    isPinned: (workspaceId) => state.pinned.includes(workspaceId),
			    /** Display title for one workspace, when the projection still holds it. */
			    titleOf(workspaceId) {
			      const item = (workspaces.list.getSnapshot().items ?? []).find(
			        (candidate) => candidate.workspaceId === workspaceId,
			      )
			      return item === undefined ? undefined : item.title
			    },
			    /** Sort immediately, ignoring the score-change gate (an explicit user ask). */
			    sortNow() {
			      state.lastScores = {}
			      return tick(true)
			    },
			    /** Open or close the control panel. */
			    setPanelOpen(open) {
			      state.panelOpen = open === true
			      emit()
			    },
			    /** Every workspace with the facts the panel displays, in current order. */
			    rows() {
			      const list = readWorkspaces()
			      const scores = scoreAll(list, readSummaries(), readArchived(), { excludeBlank: true })
			      return list.map((workspace) => ({
			        workspaceId: workspace.workspaceId,
			        title: api.titleOf(workspace.workspaceId) ?? workspace.workspaceId,
			        pinned: state.pinned.includes(workspace.workspaceId),
			        score: scores[workspace.workspaceId],
			      }))
			    },
			  }

			  // Built after `api` exists so the snapshot can read the panel rows through it.
			  api.store = createSnapshotStore(
			    () => ({
			      open: state.panelOpen,
			      mode: state.mode,
			      ready: state.ready,
			      rows: api.rows(),
			    }),
			    (listener) => {
			      listeners.add(listener)
			      return () => listeners.delete(listener)
			    },
			  )
			  return api
			}

			/** The live sorter, exposed for the menu and row UI in the same bundle. */
			let current

			/* ── DOM layer ─────────────────────────────────────────────────────────────
			 *
			 * Everything decidable without a DOM lives in lib/order.cjs and lib/menu.cjs;
			 * this section only locates nodes, calls those helpers and applies the result.
			 * The shipped 0.2.0-rc.2 sidebar exposes no slot for the view-options menu or
			 * for workspace-row actions, so these are DOM augmentations — each one is
			 * wrapped so a structural change degrades to "no control" instead of breaking
			 * the shipped menu.
			 * ------------------------------------------------------------------------- */

			/** The open right-click menu, when there is one. */
			let rowMenu

			/** Whether the footer action reached the shipped slot, for diagnostics. */
			let panelSlotInstalled = false

			/** Whether the row context-menu listener is attached, for diagnostics. */
			let rowMenuInstalled = false

			/** Read one localStorage key, tolerating a locked-down or absent store. */
			function readStored(key) {
			  try {
			    if (typeof localStorage === 'undefined') return undefined
			    return localStorage.getItem(key) ?? undefined
			  } catch {
			    return undefined
			  }
			}

			/** The interface language for this plugin's own copy. */
			function language() {
			  const tag = typeof navigator === 'undefined' ? undefined : navigator.language
			  return resolveLanguage(tag)
			}

			/**
			 * Ask the shipped menu to close itself.
			 *
			 * The menu ignores outside pointerdown for targets inside its own list, so an
			 * injected row cannot rely on that path; dispatching the Escape it already
			 * handles uses its own close sequence (and restores focus to its anchor).
			 */
			function closeViewOptionsMenu() {
			  try {
			    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
			  } catch (error) {
			    console.warn('[workspace-sort] could not close the view options menu:', error)
			  }
			}

			/** The trailing check icon of a selected menu row, if it has one. */
			function trailingIcon(button) {
			  const last = button.lastElementChild
			  return last !== null && last.tagName.toLowerCase() === 'svg' ? last : undefined
			}

			/** Whether a class name is the menu's selected-state marker. */
			function isSelectedClass(name) {
			  return /_selected(?:Fill)?$/.test(name)
			}

			/**
			 * Build one injected option row from a shipped row used as a template.
			 *
			 * Cloning the shipped 手动排序 / 最近更新 rows carries their classes, spacing and
			 * icons across, and keeps their wording in step with the interface language —
			 * only the selected state has to be set by hand.
			 *
			 * @param template - the shipped row to clone.
			 * @param selected - whether this option is the active one.
			 * @param selectedClassName - the menu's selected-state class, when known.
			 * @param checkIcon - a check icon to clone, when known.
			 * @returns the cloned row element.
			 */
			function buildOrderRow(template, selected, selectedClassName, checkIcon) {
			  const button = template.cloneNode(true)
			  button.setAttribute(INJECTED_ATTR, '')
			  for (const attribute of ['aria-keyshortcuts', 'aria-haspopup', 'aria-expanded']) {
			    button.removeAttribute(attribute)
			  }
			  for (const name of [...button.classList]) {
			    if (isSelectedClass(name)) button.classList.remove(name)
			  }
			  const clonedIcon = trailingIcon(button)
			  if (clonedIcon !== undefined) clonedIcon.remove()
			  if (selected) {
			    if (selectedClassName !== undefined) button.classList.add(selectedClassName)
			    if (checkIcon !== undefined) button.appendChild(checkIcon.cloneNode(true))
			  }
			  button.setAttribute('aria-checked', selected ? 'true' : 'false')
			  return button
			}

			/**
			 * Insert the 「工作区排序方式」 group into an open view-options menu.
			 *
			 * Idempotent: the group is marked, and the shipped menu unmounts its portal on
			 * close, so each open starts from a clean list.
			 *
			 * @param sorter - the live sorter.
			 * @returns why the group is or is not present, for the diagnostic report.
			 */
			function injectViewOptionsGroup(sorter) {
			  const list = document.querySelector(`[class*="${VIEW_OPTIONS_CLASS_SUFFIX}"]`)
			  if (list === null) return 'menu-closed'
			  if (list.querySelector(`[${INJECTED_ATTR}]`) !== null) return 'already-present'
			  if (!shouldShowWorkspaceSort(readGroupBy(readStored(VIEW_STATE_KEY)))) return 'hidden-for-mode'
			  const rows = list.querySelectorAll('button[role="menuitem"]')
			  // group / group / group / manual / updated -- the shipped order.
			  if (rows.length < 5) return 'menu-shape-unexpected'
			  const manualRow = rows[3]
			  const updatedRow = rows[4]
			  const manualWrap = manualRow.parentElement
			  if (manualWrap === null || manualWrap.parentElement !== list) return 'menu-shape-unexpected'
			  const sortLabel = manualWrap.previousElementSibling
			  if (sortLabel === null) return 'menu-shape-unexpected'
			  const beforeSortLabel = sortLabel.previousElementSibling
			  const anchor =
			    beforeSortLabel !== null && beforeSortLabel.getAttribute('role') === 'separator'
			      ? beforeSortLabel
			      : sortLabel

			  const selectedRow = list.querySelector('button[role="menuitem"][class*="_selected"]')
			  const selectedClassName =
			    selectedRow === null ? undefined : [...selectedRow.classList].find(isSelectedClass)
			  const checkIcon = selectedRow === null ? undefined : trailingIcon(selectedRow)
			  const separatorTemplate = list.querySelector('[role="separator"]')
			  const text = viewText(language())

			  const fragment = document.createDocumentFragment()
			  if (separatorTemplate !== null) fragment.appendChild(separatorTemplate.cloneNode(false))
			  const label = sortLabel.cloneNode(false)
			  label.setAttribute(INJECTED_ATTR, '')
			  label.textContent = text.orderLabel
			  fragment.appendChild(label)

			  for (const [template, mode] of [
			    [manualRow, 'manual'],
			    [updatedRow, 'updated'],
			  ]) {
			    const wrap = manualWrap.cloneNode(false)
			    const button = buildOrderRow(
			      template,
			      sorter.state.mode === mode,
			      selectedClassName,
			      checkIcon,
			    )
			    button.addEventListener('click', (event) => {
			      // Keep the event from reaching React's root listener: these nodes have no
			      // fiber of their own, so React would otherwise attribute the click to an
			      // ancestor fiber's handler.
			      event.preventDefault()
			      event.stopPropagation()
			      sorter.setMode(mode).catch((error) => {
			        console.warn('[workspace-sort] could not change the workspace sort mode:', error)
			      })
			      closeViewOptionsMenu()
			    })
			    wrap.appendChild(button)
			    fragment.appendChild(wrap)
			  }
			  list.insertBefore(fragment, anchor)
			  return 'injected'
			}

			/** Tear down the right-click menu and its listeners. */
			function closeRowMenu() {
			  if (rowMenu === undefined) return
			  const menu = rowMenu
			  rowMenu = undefined
			  menu.remove()
			  document.removeEventListener('pointerdown', onRowMenuPointerDown, true)
			  document.removeEventListener('keydown', onRowMenuKeyDown, true)
			  document.removeEventListener('scroll', closeRowMenu, true)
			  window.removeEventListener('blur', closeRowMenu)
			  window.removeEventListener('resize', closeRowMenu)
			}

			/** Close the right-click menu when a pointer lands outside it. */
			function onRowMenuPointerDown(event) {
			  if (rowMenu !== undefined && !rowMenu.contains(event.target)) closeRowMenu()
			}

			/** Close the right-click menu on Escape. */
			function onRowMenuKeyDown(event) {
			  if (event.key === 'Escape') closeRowMenu()
			}

			/**
			 * Open the workspace row menu at one point.
			 * @param sorter - the live sorter.
			 * @param workspaceId - the workspace the row belongs to.
			 * @param point - `{ x, y }` client coordinates.
			 */
			function openRowMenu(sorter, workspaceId, point) {
			  closeRowMenu()
			  const text = rowMenuText(language())
			  const menu = document.createElement('div')
			  menu.setAttribute(INJECTED_ATTR, '')
			  menu.setAttribute('role', 'menu')
			  menu.className = 'dsh-ws-surface'
			  menu.setAttribute('data-menu-material', '')

			  const title = sorter.titleOf(workspaceId)
			  if (title !== undefined && title !== '') {
			    const header = document.createElement('div')
			    header.textContent = title
			    header.className = 'dsh-ws-label'
			    menu.appendChild(header)
			  }

			  for (const entry of rowMenuEntries({ pinned: sorter.isPinned(workspaceId), text })) {
			    const button = document.createElement('button')
			    button.type = 'button'
			    button.setAttribute('role', 'menuitem')
			    button.textContent = entry.label
			    button.addEventListener('click', (event) => {
			      event.preventDefault()
			      event.stopPropagation()
			      closeRowMenu()
			      const action =
			        entry.id === 'pin'
			          ? sorter.pin(workspaceId)
			          : entry.id === 'unpin'
			            ? sorter.unpin(workspaceId)
			            : sorter.sortNow()
			      action.catch((error) => {
			        console.warn(`[workspace-sort] row action "${entry.id}" failed:`, error)
			      })
			    })
			    menu.appendChild(button)
			  }

			  document.body.appendChild(menu)
			  const rect = menu.getBoundingClientRect()
			  const at = clampMenuPosition(
			    point,
			    { width: rect.width, height: rect.height },
			    { width: window.innerWidth, height: window.innerHeight },
			    8,
			  )
			  menu.style.left = `${at.x}px`
			  menu.style.top = `${at.y}px`
			  rowMenu = menu

			  document.addEventListener('pointerdown', onRowMenuPointerDown, true)
			  document.addEventListener('keydown', onRowMenuKeyDown, true)
			  document.addEventListener('scroll', closeRowMenu, true)
			  window.addEventListener('blur', closeRowMenu)
			  window.addEventListener('resize', closeRowMenu)
			}

			/**
			 * Take over right-click on a real workspace row.
			 *
			 * The ungrouped bucket is a derived group whose row key has an empty suffix,
			 * so it is left to the native menu: there is nothing to pin.
			 *
			 * @param event - the contextmenu event.
			 * @param sorter - the live sorter.
			 */
			function onContextMenu(event, sorter) {
			  const target = event.target
			  if (!(target instanceof Element)) return
			  const row = target.closest(`[data-row-key^="workspace:"]`)
			  if (row === null) return
			  const workspaceId = workspaceIdFromRowKey(row.getAttribute('data-row-key'))
			  if (workspaceId === undefined) return
			  event.preventDefault()
			  event.stopPropagation()
			  openRowMenu(sorter, workspaceId, { x: event.clientX, y: event.clientY })
			}

			/**
			 * Install the plugin's own stylesheet once.
			 * @returns the style element, or undefined when the document cannot take one.
			 */
			function installPinStyles() {
			  const existing = document.querySelector(`style[${INJECTED_ATTR}="style"]`)
			  if (existing !== null) return existing
			  const style = document.createElement('style')
			  style.setAttribute(INJECTED_ATTR, 'style')
			  style.textContent = pinStylesheet() + menuStylesheet()
			  document.head.appendChild(style)
			  return style
			}

			/**
			 * The row's action container: its last child that holds buttons.
			 *
			 * The shipped classes are build-time hashed, so the container is located
			 * structurally instead. That container is the element the sidebar shows on row
			 * hover (`display:none` until `:hover`), which is exactly where a new row
			 * action belongs: it then inherits the same reveal, gap and alignment as the
			 * shipped "…" and "new session" buttons.
			 *
			 * @param row - one workspace row element.
			 * @returns the container, or undefined when the row has no button-bearing child.
			 */
			function rowActionsContainer(row) {
			  const children = row.children
			  for (let index = children.length - 1; index >= 0; index -= 1) {
			    if (children[index].querySelector('button') !== null) return children[index]
			  }
			  return undefined
			}

			/** The pin glyph, filled and upright when pinned, slanted and outlined when not. */
			function pinIcon(pinned) {
			  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
			  svg.setAttribute('viewBox', '0 0 16 16')
			  svg.setAttribute('width', '14')
			  svg.setAttribute('height', '14')
			  svg.setAttribute('aria-hidden', 'true')
			  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
			  path.setAttribute('d', pinPath(pinned))
			  path.setAttribute('fill', pinned ? 'currentColor' : 'none')
			  path.setAttribute('stroke', 'currentColor')
			  path.setAttribute('stroke-width', '1.2')
			  path.setAttribute('stroke-linejoin', 'round')
			  svg.appendChild(path)
			  return svg
			}

			/**
			 * Bring every real workspace row's pin button up to date.
			 *
			 * The pin is placed first inside the row's action container when the row has
			 * one, so it inherits the same hover reveal and spacing as the shipped actions;
			 * otherwise it is appended to the row. React may drop the injected node when it
			 * re-renders a row's children, so this runs again after every mutation and
			 * re-adds or re-places it. The ungrouped bucket (empty row-key suffix) is
			 * skipped: it is a derived group, not a workspace.
			 *
			 * @param sorter - the live sorter.
			 * @returns how many real workspace rows now carry a pin.
			 */
			function decorateWorkspaceRows(sorter) {
			  const rows = document.querySelectorAll('[data-row-key^="workspace:"]')
			  const lang = language()
			  let decorated = 0

			  const workspaceEntries = []
			  for (const row of rows) {
			    const workspaceId = workspaceIdFromRowKey(row.getAttribute('data-row-key'))
			    if (workspaceId === undefined) {
			      if (row.hasAttribute(DIVIDER_ATTR)) row.removeAttribute(DIVIDER_ATTR)
			      continue
			    }
			    workspaceEntries.push({ row, workspaceId })
			  }
			  const dividerWorkspaceId = findDividerWorkspaceId(
			    workspaceEntries.map((entry) => entry.workspaceId),
			    (id) => sorter.isPinned(id),
			  )

			  for (const { row, workspaceId } of workspaceEntries) {
			    decorated += 1
			    const pinned = sorter.isPinned(workspaceId)
			    const container = rowActionsContainer(row)
			    const parent = container === undefined ? row : container
			    let button = row.querySelector(`[${PIN_ATTR}]`)
			    if (button === null) {
			      button = document.createElement('button')
			      button.type = 'button'
			      button.className = PIN_CLASS
			      button.setAttribute(PIN_ATTR, workspaceId)
			      button.appendChild(pinIcon(pinned))
			      button.addEventListener('click', (event) => {
			        // The row toggles its own expansion on click, so the pin must not bubble.
			        event.preventDefault()
			        event.stopPropagation()
			        const nextPinned = !sorter.isPinned(workspaceId)
			        button.setAttribute('data-pinned', nextPinned ? '1' : '0')
			        const path = button.querySelector('path')
			        if (path !== null) {
			          path.setAttribute('d', pinPath(nextPinned))
			          path.setAttribute('fill', nextPinned ? 'currentColor' : 'none')
			        }
			        const nextLabel = pinLabel(nextPinned, lang)
			        button.setAttribute('aria-label', nextLabel)
			        button.setAttribute('title', nextLabel)
			        sorter.togglePin(workspaceId).catch((error) => {
			          console.warn('[workspace-sort] pin toggle failed:', error)
			        })
			      })
			      parent.insertBefore(button, container === undefined ? null : container.firstElementChild)
			    } else if (button.parentElement !== parent || (parent.firstElementChild !== button && container !== undefined)) {
			      // React rebuilt the row (or the action container moved): put the pin back
			      // in its place without disturbing the shipped buttons.
			      parent.insertBefore(button, container === undefined ? null : container.firstElementChild)
			    }
			    button.setAttribute('data-pinned', pinned ? '1' : '0')
			    const path = button.querySelector('path')
			    if (path !== null) {
			      path.setAttribute('d', pinPath(pinned))
			      path.setAttribute('fill', pinned ? 'currentColor' : 'none')
			    }
			    const label = pinLabel(pinned, lang)
			    button.setAttribute('aria-label', label)
			    button.setAttribute('title', label)

			    if (workspaceId === dividerWorkspaceId) {
			      row.setAttribute(DIVIDER_ATTR, 'true')
			    } else if (row.hasAttribute(DIVIDER_ATTR)) {
			      row.removeAttribute(DIVIDER_ATTR)
			    }
			  }
			  return decorated
			}

			/* ── footer panel ──────────────────────────────────────────────────────────
			 *
			 * The officially-slotted surface. `sidebar.footer.action` is a declared `list`
			 * slot, so the button is real composition rather than DOM injection, and the
			 * panel below is a self-managed container (never inside React's tree) so it
			 * cannot be clobbered by a re-render. It stays available even if every DOM
			 * augmentation above stops matching a future sidebar.
			 * ------------------------------------------------------------------------- */

			/** The open panel container, when there is one. */
			let panel

			/** Tear down the panel and its listeners. */
			function closePanel() {
			  if (panel === undefined) return
			  panel.remove()
			  panel = undefined
			  document.removeEventListener('pointerdown', onPanelPointerDown, true)
			  document.removeEventListener('keydown', onPanelKeyDown, true)
			  window.removeEventListener('resize', closePanel)
			  const sorter = current
			  if (sorter !== undefined && sorter.state.panelOpen === true) sorter.setPanelOpen(false)
			}

			/** Close the panel when a pointer lands outside it. */
			function onPanelPointerDown(event) {
			  if (panel !== undefined && !panel.contains(event.target)) closePanel()
			}

			/** Close the panel on Escape. */
			function onPanelKeyDown(event) {
			  if (event.key === 'Escape') closePanel()
			}

			/**
			 * Build one clickable panel row.
			 * @param options - label, pressed state and handler.
			 * @returns the button element.
			 */
			function panelButton(options) {
			  const button = document.createElement('button')
			  button.type = 'button'
			  button.textContent = options.label
			  if (options.pressed !== undefined) button.setAttribute('aria-pressed', String(options.pressed))
			  button.addEventListener('click', (event) => {
			    event.preventDefault()
			    event.stopPropagation()
			    options.onClick()
			  })
			  return button
			}

			/**
			 * Fill the panel body from the sorter's current state.
			 * @param sorter - the live sorter.
			 */
			function renderPanel(sorter) {
			  const text = panelText(language())
			  const body = panel.querySelector(`[${INJECTED_ATTR}="body"]`)
			  if (body === null) return
			  body.textContent = ''
			  const snapshot = sorter.store.getSnapshot()

			  const modeLabel = document.createElement('div')
			  modeLabel.textContent = text.modeLabel
			  modeLabel.className = 'dsh-ws-label'
			  body.appendChild(modeLabel)

			  for (const [mode, label] of [
			    ['manual', text.manual],
			    ['updated', text.updated],
			  ]) {
			    body.appendChild(
			      panelButton({
			        label,
			        pressed: snapshot.mode === mode,
			        onClick: () => {
			          closePanel()
			          sorter.setMode(mode).catch((error) => {
			            console.warn('[workspace-sort] could not change the workspace sort mode:', error)
			          })
			        },
			      }),
			    )
			  }

			  const separator = document.createElement('div')
			  separator.setAttribute('role', 'separator')
			  body.appendChild(separator)

			  const actions = document.createElement('div')
			  actions.style.cssText = 'margin-top:2px'
			  actions.appendChild(
			    panelButton({
			      label: text.sortNow,
			      onClick: () => {
			        closePanel()
			        sorter.sortNow().catch((error) => {
			          console.warn('[workspace-sort] sort now failed:', error)
			        })
			      },
			    }),
			  )
			  body.appendChild(actions)

			  if (sorter.search) {
			    const search = sorter.search
			    body.appendChild(separator.cloneNode(false))
			    body.appendChild(panelButton({
			      label: text.workspaceSearch,
			      pressed: search.enabled,
			      onClick: () => {
			        search.toggle()
			        renderPanel(sorter)
			      },
			    }))
			  }
			}

			/**
			 * Open the panel.
			 * @param sorter - the live sorter.
			 */
			function openPanel(sorter) {
			  closePanel()
			  const text = panelText(language())
			  const container = document.createElement('div')
			  container.setAttribute(INJECTED_ATTR, 'panel')
			  container.setAttribute('role', 'dialog')
			  container.setAttribute('aria-label', text.title)
			  container.className = 'dsh-ws-surface'
			  container.setAttribute('data-menu-material', '')
			  container.style.left = '12px'
			  container.style.bottom = '56px'

			  const body = document.createElement('div')
			  body.setAttribute(INJECTED_ATTR, 'body')
			  container.appendChild(body)

			  document.body.appendChild(container)
			  panel = container
			  renderPanel(sorter)

			  document.addEventListener('pointerdown', onPanelPointerDown, true)
			  document.addEventListener('keydown', onPanelKeyDown, true)
			  window.addEventListener('resize', closePanel)
			  sorter.setPanelOpen(true)
			}

			/**
			 * Toggle the panel from the footer action.
			 * @param sorter - the live sorter.
			 */
			function togglePanel(sorter) {
			  if (panel === undefined) openPanel(sorter)
			  else closePanel()
			}

			/**
			 * Register the footer action into the shipped sidebar slot.
			 *
			 * `ctx.inject` keeps `slots` optional: the callback runs when the service is
			 * present (and again if it is replaced), so this bundle still loads on a
			 * deployment without the sidebar. React comes from the frozen platform module
			 * table; a missing one only costs the button.
			 *
			 * @param ctx - client Cordis context.
			 * @param sorter - the live sorter.
			 */
			function installFooterSlot(ctx, sorter) {
			  if (typeof ctx.inject !== 'function') return
			  ctx.inject(['slots'], (slotsCtx) => {
			    try {
			      const React = require('react')
			      if (React === undefined || typeof React.createElement !== 'function') return
			      const text = panelText(language())

			      /**
			       * The footer button.
			       *
			       * The slot framework turns each injected `hooks` entry into a selector
			       * hook named after it — `hooks: { panel }` becomes `props.usePanel` — so
			       * the button follows the panel's open state instead of guessing. When the
			       * framework does not supply the hook, it falls back to the module's own
			       * knowledge, which keeps the button working either way.
			       */
			      const FooterAction = (props) => {
			        const usePanel = props === undefined ? undefined : props.usePanel
			        const open =
			          typeof usePanel === 'function'
			            ? usePanel((state) => state.open === true) === true
			            : panel !== undefined
			        return React.createElement(
			          'button',
			          {
			            type: 'button',
			            'data-dsh-ws-panel-toggle': '',
			            'aria-label': text.open,
			            title: text.open,
			            'aria-expanded': open ? 'true' : 'false',
			            onClick: () => {
			              togglePanel(sorter)
			            },
			            style: {
			              display: 'inline-flex',
			              alignItems: 'center',
			              justifyContent: 'center',
			              width: '28px',
			              height: '28px',
			              padding: 0,
			              border: 0,
			              borderRadius: 'var(--dsw-radius-md,6px)',
			              background: open ? 'var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.18))' : 'transparent',
			              color: 'var(--dsw-alias-label-secondary,#c9c9c9)',
			              cursor: 'pointer',
			            },
			          },
			          React.createElement(
			            'svg',
			            { viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true' },
			            React.createElement('path', {
			              d: 'M2 4h12M2 8h12M2 12h8',
			              fill: 'none',
			              stroke: 'currentColor',
			              'stroke-width': '1.4',
			              'stroke-linecap': 'round',
			            }),
			          ),
			        )
			      }

			      slotsCtx.slots.inject('sidebar.footer.action', () =>
			        slotsCtx.slots.register(
			          {
			            name: 'sidebar.footer.action',
			            id: 'workspace-sort',
			            order: 500,
			            inject: () => ({ hooks: { panel: sorter.store } }),
			          },
			          FooterAction,
			        ),
			      )
			      panelSlotInstalled = true
			      reportNow()
			    } catch (error) {
			      console.warn('[workspace-sort] footer action unavailable:', error)
			    }
			  })
			}

			/** The last diagnostic payload sent, so unchanged reports are not repeated. */
			let lastDiagnosticKey

			/** What the most recent UI pass observed, for out-of-band re-reports. */
			let lastObserved = { viewOptions: 'not-run', rowPins: -1 }

			/**
			 * Tell the host half what the UI wiring actually achieved at runtime.
			 *
			 * The DOM unit tests run against a faithful reconstruction of the shipped
			 * markup; only the live window can confirm the plugin matched the real thing.
			 * Reporting the outcome makes that difference observable instead of assumed.
			 * Fire-and-forget: a diagnostic must never disturb the interface.
			 *
			 * @param observed - what the current UI pass observed.
			 */
			function reportDiagnostic(observed) {
			  if (observed !== undefined) lastObserved = observed
			  try {
			    const sorter = current
			    const payload = {
			      ...lastObserved,
			      panelSlot: panelSlotInstalled === true,
			      rowMenuInstalled: rowMenuInstalled === true,
			      panelOpen: panel !== undefined,
			      mode: sorter === undefined ? undefined : sorter.state.mode,
			      ready: sorter === undefined ? false : sorter.state.ready,
			      language: language(),
			      href: typeof location === 'undefined' ? undefined : location.pathname,
			    }
			    const key = JSON.stringify(payload)
			    if (key === lastDiagnosticKey) return
			    lastDiagnosticKey = key
			    void callHost('diagReport', { report: payload }).catch(() => {
			      // A missing route (older host half) is not worth a console warning.
			    })
			  } catch (error) {
			    console.warn('[workspace-sort] diagnostic report failed:', error)
			  }
			}

			/**
			 * Re-send the diagnostic with the latest observations.
			 *
			 * Used when something changes outside a UI pass — the footer slot landing
			 * asynchronously, or a pin toggling — so the report is not left stale.
			 */
			function reportNow() {
			  reportDiagnostic()
			}

			/**
			 * Install the DOM augmentations, each independently guarded.
			 * @param ctx - client Cordis context, used for effect disposal.
			 * @param sorter - the live sorter.
			 */
			function installUi(ctx, sorter) {
			  if (typeof document === 'undefined') return
			  const onContext = (event) => {
			    try {
			      onContextMenu(event, sorter)
			    } catch (error) {
			      console.warn('[workspace-sort] context menu failed:', error)
			    }
			  }
			  document.addEventListener('contextmenu', onContext, true)
			  rowMenuInstalled = true
			  ctx.effect(
			    () => () => {
			      document.removeEventListener('contextmenu', onContext, true)
			      rowMenuInstalled = false
			      closeRowMenu()
			    },
			    'workspace-sort: workspace row context menu',
			  )

			  try {
			    installPinStyles()
			  } catch (error) {
			    console.warn('[workspace-sort] sidebar styles failed:', error)
			  }
			  if (typeof MutationObserver !== 'function') return

			  let scheduled = false
			  const run = () => {
			    scheduled = false
			    let viewOptions = 'not-run'
			    try {
			      viewOptions = injectViewOptionsGroup(sorter)
			    } catch (error) {
			      viewOptions = 'error'
			      console.warn('[workspace-sort] view options injection failed:', error)
			    }
			    let rowPins = -1
			    try {
			      rowPins = decorateWorkspaceRows(sorter)
			    } catch (error) {
			      console.warn('[workspace-sort] row pin decoration failed:', error)
			    }
			    sorter.search?.sync()
			    reportDiagnostic({ viewOptions, rowPins })
			  }
			  const observer = new MutationObserver(() => {
			    if (scheduled) return
			    scheduled = true
			    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run)
			    else queueMicrotask(run)
			  })
			  observer.observe(document.body, {
			    childList: true, subtree: true, attributes: true, attributeFilter: ['tabindex'],
			  })
			  ctx.effect(
			    () => () => {
			      observer.disconnect()
			      closeRowMenu()
			    },
			    'workspace-sort: sidebar DOM observer',
			  )
			  // A pin change does not always mutate the DOM, so refresh on state changes too.
			  ctx.effect(() => sorter.subscribe(run), 'workspace-sort: row pin refresh')
			  run()
			}

			/**
			 * Client plugin body.
			 * @param ctx - client Cordis context.
			 */
			function apply(ctx) {
			  try {
			    const sorter = createSorter(ctx)
			    sorter.start()
			    current = sorter
			    installUi(ctx, sorter)
			    installFooterSlot(ctx, sorter)
			    // Search is optional: an older or headless client must still sort and pin.
			    if (typeof ctx.inject === 'function' && typeof document !== 'undefined') {
			      ctx.inject(['slots', 'uiWorkspace', 'locale', 'sessions', 'workspaces'], (searchCtx) => {
			        searchCtx.effect(() => {
			          const search = exports.createSearch(searchCtx, sorter, language(), pinIcon, readStored)
			          sorter.search = search
			          search.sync()
			          return () => {
			            if (sorter.search === search) delete sorter.search
			            search.dispose()
			          }
			        }, 'workspace-sort: sidebar search')
			      })
			    }
			    ctx.effect(
			      () => () => {
			        closePanel()
			      },
			      'workspace-sort: panel disposal',
			    )
			  } catch (error) {
			    console.error('[workspace-sort] client half failed to start:', error)
			  }
			}

			const inject = ['sessions', 'workspaces']

			exports.createSorter = createSorter
			exports.getSorter = () => current
			exports.apply = apply
			exports.inject = inject
			exports.injectViewOptionsGroup = injectViewOptionsGroup
			exports.decorateWorkspaceRows = decorateWorkspaceRows
			exports.installPinStyles = installPinStyles
			exports.installFooterSlot = installFooterSlot
			exports.reportDiagnostic = reportDiagnostic
			exports.reportNow = reportNow
			exports.openPanel = openPanel
			exports.closePanel = closePanel
			exports.togglePanel = togglePanel
			exports.renderPanel = renderPanel
			exports.getPanel = () => panel
			exports.onContextMenu = onContextMenu
			exports.pinPath = pinPath
			exports.PIN_PATH_SLANTED = PIN_PATH_SLANTED
			exports.PIN_PATH_UPRIGHT = PIN_PATH_UPRIGHT
			exports.closeRowMenu = closeRowMenu
		}
		return module.exports;
	}
});
