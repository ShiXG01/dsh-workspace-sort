'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { searchGroups } = require('../lib/search.cjs')

const ids = Array.from({ length: 135 }, (_, i) => 's' + i)
const sessions = { byId: {
  ...Object.fromEntries(ids.map((id, updatedAt) => [id, { updatedAt, title: id }])),
  archive: { updatedAt: 200 }, other: { title: 'DEEP in the conversation' },
  blank: { blank: true }, child: { origin: 'subagent' },
} }
const registry = {
  items: [
    { workspaceId: 'api', title: 'deepseek-api', sessionIds: [] },
    { workspaceId: 'other', title: 'Test', path: '/deep', sessionIds: ['other'] },
    { workspaceId: 'ds', title: 'DeepSeek', sessionIds: [...ids, 's2', 'blank', 'child', 'missing', 'archive'] },
    { workspaceId: 'def', title: 'default-workspace', sessionIds: [] },
  ],
  archivedSessionIds: ['archive'], pinnedSessionIds: ['s2', 'archive'],
}
const find = (q, view = {}) => searchGroups(q, registry, sessions, view,
  key => key === 'workspace.defaultName' ? '默认工作区' : '未命名', id => id === 'api')

test('match only displayed names, preserving registry order, pins and all 135 visible rows', () => {
  const before = structuredClone(registry)
  const groups = find(' DEEp ')
  assert.deepEqual(groups.map(g => [g.id, g.pinned]), [['api', true], ['ds', false]])
  assert.equal(groups[1].rows.length, 135)
  assert.deepEqual(groups[1].rows.slice(0, 3).map(r => r.id), ['s2', 's134', 's133'])
  assert.equal(find('默认')[0].id, 'def')
  assert.deepEqual(find('   '), [])
  assert.deepEqual(registry, before)
})

test('manual session order, archived visibility and missing summaries', () => {
  const [archived] = find('deep', { archivedFilter: 'only' })
  assert.equal(archived.id, 'ds')
  assert.deepEqual(archived.rows.map(r => [r.id, r.pinned, r.archived]), [['archive', false, true]])
  const rows = find('deep', { archivedFilter: 'show', orderBy: 'manual',
    sessionOrderByAccount: { ds: ['s4', 's8', 's2'] } })[1].rows
  assert.deepEqual(rows.slice(0, 4).map(r => r.id), ['s2', 's4', 's8', 's134'])
  assert.equal(rows.at(-1).id, 'archive')
})
