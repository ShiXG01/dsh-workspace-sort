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
