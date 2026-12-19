const { test } = require('node:test')
const assert = require('node:assert/strict')
const { Subject } = require('rxjs')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

// Use the real service and RxJS subscriptions against a small desktop host.
// A terminal exposes the same single sendInput path for typing and paste.
class Element extends EventTarget {
    children = []
    classList = { add () {}, remove () {}, toggle () {} }
    append (...items) { this.children.push(...items) }
    setAttribute () {}
    insertBefore (item, before) {
        item.parentElement = this
        this.children.splice(before ? this.children.indexOf(before) : 0, 0, item)
    }
    remove () {
        this.parentElement.children = this.parentElement.children.filter(x => x !== this)
    }
}

class Terminal {
    frontend = { focus () {} }
    destroyed$ = new Subject()
    sessionChanged$ = new Subject()
    session = { open: true, closed$: new Subject() }
    input = []
    toolbar = new Element()
    grip = new Element()
    element = { nativeElement: Object.assign(new Element(), {
        querySelector: selector => selector.endsWith('.drag-handle') ? this.grip : null,
    }) }

    constructor () { this.toolbar.insertBefore(this.grip, null) }
    sendInput (data) { this.input.push(data.toString()) }
    get checkbox () { return this.toolbar.children[0].children[0] }
    select (value) {
        this.checkbox.checked = value
        this.checkbox.dispatchEvent(new Event('change'))
    }
}

class Split {
    destroyed$ = new Subject()
    tabRemoved$ = new Subject()
    tabAdded$ = new Subject()
    panes = Array.from({ length: 3 }, () => Object.assign(new Terminal(), { parent: this }))
    focused = this.panes[0]
    getAllTabs () { return this.panes }
    getFocusedTab () { return this.focused }
    getMaximizedTab () { return null }
    splitTab () { throw Error('unexpected split') }
    onTabDropped () { throw Error('unexpected drop') }
}

const modules = {
    '@angular/core': { Injectable: () => target => target, Inject: () => () => {} },
    'tabby-core': { SplitTabComponent: Split },
    'tabby-terminal': { BaseTerminalTabComponent: Terminal },
    rxjs: require('rxjs'),
}
function load (name) {
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', name + '.ts'), 'utf8')
    const js = ts.transpileModule(source, {
        compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, experimentalDecorators: true },
    }).outputText
    const exports = {}
    const document = { body: new Element(), createElement: () => new Element() }
    new Function('exports', 'require', 'document', js)(exports, id => modules[id], document)
    modules['./' + name] = exports
    return exports
}

load('tabIndices')
const { PaneBroadcastService } = load('paneBroadcast.service')
const { SessionControlsService } = load('sessionControls.service')

function host () {
    const split = new Split()
    const other = new Split()
    const app = {
        tabs: [split, other], activeTab: split,
        activeTabChange$: new Subject(), tabsChanged$: new Subject(),
        closed: [], closeTab (tab) { this.closed.push(tab) },
        explodeTab (tab) { return tab.panes },
        combineTabsInto () { throw Error('unexpected combine') },
    }
    const hotkeys = { id: null, matchActiveHotkey (partial) { return partial ? null : this.id } }
    const native = { cancel () {}, focusAllTabs () { throw Error('whole-window broadcast') }, focusAllPanes () {} }
    const provider = { async getItems () {
        return ['Focus all tabs', 'Focus all panes', 'Close', 'Split', 'Copy'].map(label => ({ label }))
    } }
    const broadcast = new PaneBroadcastService(app, native, { notice () {} }, { t: key => key }, [provider])
    const config = { store: { sidebarPlus: {} } }
    const controls = new SessionControlsService(config, app, hotkeys, broadcast)
    return { split, other, app, controls, native, broadcast, hotkeys, provider, config }
}

test('synchronized input stays in one split and follows focus and live checkboxes', () => {
    const { split, other, controls, native, broadcast } = host()
    const [a, b, c] = split.panes
    controls.sync(true)
    native.focusAllTabs()
    assert.ok(split.panes.every(p => p.checkbox.checked && p.toolbar.children[1] === p.grip))
    a.sendInput(Buffer.from('one'))
    b.select(false)
    a.sendInput('two')
    split.focused = b
    b.sendInput('private')
    split.focused = c
    c.sendInput('\x03')
    c.sendInput('\x1b[I')
    c.sendInput('\x1b[20;40R')
    b.select(true)
    c.sendInput('paste')
    assert.deepEqual(a.input, ['one', 'two', '\x03', 'paste'])
    assert.deepEqual(b.input, ['one', 'private', 'paste'])
    assert.deepEqual(c.input, ['one', 'two', '\x03', '\x1b[I', '\x1b[20;40R', 'paste'])
    assert.ok(other.panes.every(p => p.input.length === 0))
    native.focusAllPanes()
    assert.equal(broadcast.active, false)
    assert.ok(split.panes.every(p => p.sendInput === Terminal.prototype.sendInput && p.toolbar.children.length === 1))
    c.sendInput('local')
    assert.equal(a.input.length, 4)
    controls.ngOnDestroy()
})

test('layout is locked only during broadcast and blocked shortcuts never become terminal input', async () => {
    const { app, split, other, controls, provider, hotkeys, native } = host()
    const oldMenu = provider.getItems
    const oldFocus = native.focusAllTabs
    const oldMatch = hotkeys.matchActiveHotkey
    controls.sync(true)
    controls.sync(true)
    const menu = await provider.getItems(split.panes[0])
    assert.equal(menu[0].label, 'Synchronize input across panes')
    menu[0].click()
    const locked = await provider.getItems(split.panes[0])
    assert.deepEqual(locked.filter(x => x.enabled === false).map(x => x.label), ['Close', 'Split'])
    assert.equal(locked[0].label, 'Stop synchronized input')
    assert.equal(await split.splitTab(), null)
    split.onTabDropped()
    app.combineTabsInto(other)
    assert.deepEqual(app.explodeTab(split), [])
    assert.equal(app.explodeTab(other), other.panes)
    await app.closeTab(split, true, true)
    await app.closeTab(other)
    assert.deepEqual(app.closed, [other])
    for (const id of ['split-left', 'split-right', 'split-top', 'split-bottom', 'close-pane', 'combine-tabs',
        'explode-tab', 'pane-maximize', 'rearrange-panes', 'close-tab', 'switch-profile']) {
        hotkeys.id = id
        assert.equal(hotkeys.matchActiveHotkey(), 'sidebar-plus-layout-locked')
        assert.ok(hotkeys.matchActiveHotkey(true))
        await Promise.resolve()
        assert.equal(hotkeys.matchActiveHotkey(true), null)
    }
    hotkeys.id = 'focus-all-tabs'
    assert.equal(hotkeys.matchActiveHotkey(), 'focus-all-tabs')
    assert.equal(hotkeys.matchActiveHotkey(true), 'focus-all-tabs')
    controls.sync(false)
    assert.equal(split.splitTab, Split.prototype.splitTab)
    assert.equal(split.onTabDropped, Split.prototype.onTabDropped)
    assert.equal(app.explodeTab(split), split.panes)
    assert.equal(native.focusAllTabs, oldFocus)
    assert.equal(provider.getItems, oldMenu)
    assert.equal(hotkeys.matchActiveHotkey, oldMatch)
})

test('single panes and disconnected sessions cannot start a broadcast, lifecycle changes stop it', () => {
    const { app, split, other, controls, broadcast } = host()
    controls.sync(true)
    const [a, b, c] = split.panes
    split.panes = [a]
    broadcast.toggle()
    assert.equal(broadcast.active, false)
    split.panes = [a, b, c]
    b.session.open = false
    broadcast.toggle()
    assert.equal(broadcast.active, false)
    b.session.open = true
    for (const event of [a.session.closed$, b.sessionChanged$, c.destroyed$, split.tabAdded$, split.tabRemoved$, app.activeTabChange$]) {
        broadcast.toggle()
        assert.equal(broadcast.count, 3)
        a.select(false)
        event.next(other)
        assert.equal(broadcast.active, false)
        assert.equal(broadcast.count, 0)
        assert.equal(a.sendInput, Terminal.prototype.sendInput)
    }
    controls.ngOnDestroy()
})

test('fixed numbers follow tabs and shortcuts, reverting to positions outside the grouped strip', () => {
    const { app, split, other, controls, hotkeys, config } = host()
    const match = id => {
        hotkeys.id = id
        return hotkeys.matchActiveHotkey()
    }
    controls.sync(true)
    assert.equal(controls.fixedIndices, false)
    config.store.sidebarPlus.fixedTabIndices = true
    controls.sync(true)
    app.tabs.reverse()
    app.tabsChanged$.next()
    assert.equal(controls.numberOf(split), 1)
    assert.equal(match('tab-1'), 'tab-2')
    assert.equal(match('tab-2'), 'tab-1')
    assert.equal(match('split-right'), 'split-right')
    app.tabs.pop()
    app.tabsChanged$.next()
    assert.equal(match('tab-1'), 'sidebar-plus-vacant-index')
    assert.equal(controls.numberOf(other), 2)
    config.store.appearance = { tabsLocation: 'left' }
    controls.sync(true)
    assert.equal(match('tab-1'), 'tab-1')
    assert.equal(controls.numberOf(other), 1)
    controls.ngOnDestroy()
})

test('failure to mount a pane restores the original input handlers and layout', () => {
    const { split, controls, broadcast } = host()
    controls.sync(true)
    split.panes[1].toolbar.insertBefore = () => { throw new Error('toolbar gone') }
    assert.throws(() => broadcast.toggle(), /toolbar gone/)
    assert.equal(broadcast.active, false)
    assert.equal(split.splitTab, Split.prototype.splitTab)
    assert.ok(split.panes.every(p => p.sendInput === Terminal.prototype.sendInput && p.toolbar.children.length === 1))
    controls.ngOnDestroy()
})
