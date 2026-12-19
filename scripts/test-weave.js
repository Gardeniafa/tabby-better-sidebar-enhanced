const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

// Exercise the production state machines without booting an Electron window.
function load (name) {
    const code = fs.readFileSync(path.join(__dirname, '..', 'src', name + '.ts'), 'utf8')
    const js = ts.transpileModule(code, {
        compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS },
    }).outputText
    const exports = {}
    new Function('exports', js)(exports)
    return exports
}

const { SessionGroups, commonSource, groupPalette, DEFAULT_PALETTE, UNGROUPED_ID } = load('sessionGroups')
const { remoteDirectory, Osc7Reader, DirectoryFollower } = load('terminalDirectory')

test('new tabs share a group only when they have the same profile group ID', () => {
    const model = new SessionGroups()
    const [a, b, c, d] = [{}, {}, {}, {}]
    const groups = model.sync(new Map([[a, 'one'], [b, 'two'], [c, 'one'], [d, null]]), true)
    assert.equal(groups.length, 3)
    assert.equal(model.idOf(d), UNGROUPED_ID)
    assert.deepEqual(groups[0].tabs, [a, c])
    assert.equal(groups[0].pureId, 'one')
    assert.equal(groups[1].pureId, 'two')
    assert.equal(groups[2].pureId, null)
})

test('auto grouping switch affects new tabs only, including a split still being built', () => {
    const model = new SessionGroups()
    const a = {}, b = {}, c = {}
    const sources = new Map([[a, 'dev'], [b, undefined]])
    model.sync(sources, false)
    assert.equal(model.idOf(b), undefined)
    sources.set(b, 'dev')
    model.sync(sources, true)
    assert.equal(model.idOf(a), UNGROUPED_ID)
    assert.notEqual(model.idOf(b), UNGROUPED_ID)
    sources.set(c, 'dev')
    model.sync(sources, false)
    assert.equal(model.idOf(c), UNGROUPED_ID)
    model.move(c, model.idOf(b))
    assert.deepEqual(model.sync(sources, false)[1].tabs, [b, c])
    model.move(c, UNGROUPED_ID)
    model.sync(sources, true)
    assert.equal(model.idOf(c), UNGROUPED_ID)
})

test('mixing and restoring purity keeps group identity and independent color, drops empty groups', () => {
    const model = new SessionGroups()
    const a = {}, b = {}
    const sources = new Map([[a, 'dev'], [b, 'prod']])
    model.sync(sources, true)
    const id = model.idOf(a)
    model.recolor(id, '#dabcff')
    model.move(b, id)
    const mixed = model.sync(sources, true)
    assert.equal(mixed.length, 1)
    assert.equal(mixed[0].pureId, null)
    assert.equal(mixed[0].color, '#dabcff')
    sources.delete(b)
    const pure = model.sync(sources, true)[0]
    assert.equal(pure.id, id)
    assert.equal(pure.pureId, 'dev')
    assert.equal(pure.color, '#dabcff')
    assert.deepEqual(model.sync(new Map(), true), [])
    assert.equal(model.sync(new Map([[{}, 'dev']]), true)[0].color, undefined)
})

test('manual rename stays ordinary, even after all foreign members leave', () => {
    const model = new SessionGroups()
    const a = {}, b = {}, c = {}
    const sources = new Map([[a, 'dev'], [b, 'prod']])
    model.sync(sources, true)
    const id = model.idOf(a)
    model.rename(id, '  专项调试  ')
    model.move(b, id)
    model.sync(sources, true)
    model.move(b, UNGROUPED_ID)
    sources.set(c, 'dev')
    const groups = model.sync(sources, true)
    assert.equal(groups[0].customName, '专项调试')
    assert.equal(groups[0].pureId, null)
    assert.notEqual(model.idOf(c), id)
    assert.equal(groups[2].pureId, 'dev')
})

test('manual group can become pure for a different profile group', () => {
    const model = new SessionGroups()
    const a = {}, b = {}
    const sources = new Map([[a, 'dev'], [b, 'prod']])
    model.sync(sources, false)
    const id = model.create(a)
    model.move(b, id)
    assert.equal(model.sync(sources, false)[0].pureId, null)
    sources.delete(a)
    assert.equal(model.sync(sources, false)[0].pureId, 'prod')
    model.move(b, UNGROUPED_ID)
    assert.deepEqual(model.sync(sources, false).map(g => g.id), [UNGROUPED_ID])
})

test('every pane must have the same known source', () => {
    assert.equal(commonSource([]), undefined)
    assert.equal(commonSource(['a', null]), null)
    assert.equal(commonSource(['a', 'b']), null)
    assert.equal(commonSource(['a', 'a']), 'a')
})

test('invalid saved palette slots fall back individually', () => {
    const colors = groupPalette(['#003b57', 'bad', '#fff', 'var(--x)'])
    assert.equal(colors[0], '#003b57')
    assert.deepEqual(colors.slice(1), DEFAULT_PALETTE.slice(1))
    assert.deepEqual(groupPalette(undefined), DEFAULT_PALETTE)
})

test('OSC 7 decodes UTF-8 with spaces, even when the entire report is split', () => {
    const reader = new Osc7Reader()
    const paths = []
    const sequence = 'banner\x1b]7;file://host/home/%E5%BC%80%E5%8F%91%20files/\x1b\\$ '
    for (const c of sequence) {
        reader.feed(c, path => paths.push(path))
    }
    reader.feed('\x1b]7;file:///tmp\x07\x1b]7;file://host/\x07', p => paths.push(p))
    assert.deepEqual(paths, ['/home/开发 files', '/tmp', '/'])
})

test('ordinary output and malformed or excessive OSC payloads are ignored', () => {
    const reader = new Osc7Reader()
    const paths = []
    for (const text of [
        'cd /tmp\n', 'user@host:/var$ ', '\x1b]7;http://host/tmp\x07', '\x1b]7;file:///tmp%00xx\x07',
        '\x1b]7;file:///tmp%ZZ\x07', '\x1b]7;file:///usr\x18', '\x1b]7;file://host/' + 'A'.repeat(30000),
        '\x1b]7;file:///ok\x07',
    ]) {
        reader.feed(text, p => paths.push(p))
    }
    assert.deepEqual(paths, ['/ok'])
    assert.equal(remoteDirectory('../tmp'), null)
    assert.equal(remoteDirectory('~/foo'), null)
    assert.equal(remoteDirectory('/srv/x=y'), '/srv/x=y')
})

test('follow waits for SFTP readiness and path editing, tolerates manual browsing, resets per host', () => {
    const follower = new DirectoryFollower()
    const navigated = []
    const panel = {
        path: '/', fileList: null, editingPath: null,
        navigate: async (path, fallback) => { navigated.push([path, fallback]) },
    }
    follower.update(panel, '/home/a')
    panel.fileList = []
    panel.editingPath = '/var'
    follower.update(panel, '/home/a')
    assert.equal(navigated.length, 0)
    panel.editingPath = null
    follower.update(panel, '/home/a')
    panel.path = '/etc'
    follower.update(panel, '/home/a')
    assert.deepEqual(navigated, [['/home/a', true]])
    follower.reset()
    follower.update(panel, '/home/a')
    assert.equal(navigated.length, 2)
})

const { tabDropAction, groupExitSide } = load('sessionGroups')
const { columnWidth, withOwnership, ownerLabel } = load('sftpColumns')
const { formatColumnDate } = load('sftpDate')

test('stack loose tabs at the centre and keep both edges available for ordering', () => {
    assert.equal(tabDropAction(.1, true), 'before')
    assert.equal(tabDropAction(.5, true), 'stack')
    assert.equal(tabDropAction(.9, true), 'after')
    assert.equal(tabDropAction(.4, false), 'before')
    assert.equal(tabDropAction(.6, false), 'after')
    const model = new SessionGroups()
    const [a, b, c] = [{}, {}, {}]
    const sources = new Map([[a, 'dev'], [b, 'dev'], [c, 'live']])
    model.sync(sources, false)
    const id = model.create(a)
    model.move(b, id)
    const view = () => model.sync(sources, false).find(group => group.id === id)
    assert.equal(view().pureId, 'dev')
    model.move(c, id)
    assert.equal(view().pureId, null)
    model.move(c, UNGROUPED_ID)
    assert.equal(view().pureId, 'dev')
})

test('drag beyond a group edge without requiring space between adjacent groups', () => {
    const strip = { left: 200, right: 600 }
    assert.equal(groupExitSide(589, 12, strip, false, true), null)
    assert.equal(groupExitSide(589, 42, strip, false, true), 'right')
    assert.equal(groupExitSide(211, -42, strip, true, false), 'left')
    assert.equal(groupExitSide(589, 200, strip, false, false), null)
    assert.equal(groupExitSide(620, 231, strip, false, false), 'right')
    assert.equal(groupExitSide(175, -94, strip, false, false), 'left')
})

test('loose tabs stay beside the group they left, including after direct transfers', () => {
    const groups = new SessionGroups()
    const [one, a, b, c, two] = [{}, {}, {}, {}, {}]
    const tabs = new Map([[one, null], [a, 'A'], [b, 'A'], [c, 'B'], [two, null]])
    const order = () => groups.sync(tabs, true).map(g => g.tabs)
    assert.deepEqual(order(), [[one], [a, b], [c], [two]])
    groups.move(b, UNGROUPED_ID)
    assert.deepEqual(order(), [[one], [a], [b], [c], [two]])
    groups.move(b, groups.idOf(c))
    assert.deepEqual(order(), [[one], [a], [b, c], [two]])
    groups.move(a, UNGROUPED_ID)
    assert.deepEqual(order(), [[one, a], [b, c], [two]])
})

test('column formats use local time, two-digit fields and selectable precision', () => {
    const date = new Date(2026, 11, 1, 8, 4, 2)
    const format = precision => formatColumnDate(date, 'iso', 'en-US', precision)
    assert.equal(format('date'), '2026-12-01')
    assert.equal(format('minute'), '2026-12-01 08:04')
    assert.equal(format('second'), '2026-12-01 08:04:02')
    assert.equal(formatColumnDate(date, 'dmy', 'en-US', 'second'), '01/12/2026 08:04:02')
})

test('column sizes are rounded and bounded for mouse and keyboard changes', () => {
    assert.equal(columnWidth('name', -200), 56)
    assert.equal(columnWidth('date', 5), 38)
    assert.equal(columnWidth('size', 95.7), 96)
    assert.equal(columnWidth('group', 1500), 900)
})

test('preserve ownership without changing the original SFTP session or making extra requests', async () => {
    let calls = 0
    const session = {
        async readdir () {
            calls++
            return [this._makeFile('/a', { metadata: { gid: 0, uid: 42, user: 'test' } })]
        },
        _makeFile (path) { return { fullPath: path } },
    }
    const panel = withOwnership(session)
    const [entry] = await panel.readdir()
    assert.equal(calls, 1)
    assert.equal(ownerLabel(entry, 'group'), '0')
    assert.equal(ownerLabel(entry, 'owner'), 'test')
    assert.deepEqual(await session.readdir(), [{ fullPath: '/a' }])
    assert.equal(ownerLabel({ uid: 0 }, 'owner'), '0')
    assert.equal(ownerLabel({ group: 'staff', gid: 1 }, 'group'), 'staff')
    assert.equal(ownerLabel({}, 'group'), '—')
    const newerHost = { readdir: async () => [{ owner: 'root' }] }
    assert.equal(withOwnership(newerHost), newerHost)
})

const { TabIndices } = load('tabIndices')

test('fixed numbers and keyboard targets survive sorting, pinning and gap reuse', () => {
    const numbers = new TabIndices()
    const a = {}, b = {}, c = {}, d = {}
    numbers.sync([a, b, c])
    numbers.sync([c, a, b])
    assert.deepEqual([c, a, b].map(t => numbers.numberOf(t)), [3, 1, 2])
    assert.equal(numbers.hotkey('tab-1', [c, a, b]), 'tab-2')
    assert.equal(numbers.hotkey('next-tab', [c, a, b]), 'next-tab')
    numbers.sync([c, a])
    assert.equal(numbers.hotkey('tab-2', [c, a]), 'sidebar-plus-vacant-index')
    assert.equal(numbers.hotkey('tab-3', [c, a]), 'tab-1')
    numbers.sync([c, a, d])
    assert.equal(numbers.numberOf(d), 2)
    assert.equal(numbers.numberOf(b), undefined)
    numbers.sync([])
    numbers.sync([c, a, d])
    assert.equal(numbers.numberOf(c), 1)
})
