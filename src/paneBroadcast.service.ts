import { Inject, Injectable, OnDestroy } from '@angular/core'
import { Subject, Subscription } from 'rxjs'
import {
    AppService, BaseTabComponent, MenuItemOptions, NotificationsService, SplitTabComponent, TabContextMenuItemProvider,
} from 'tabby-core'
import { BaseTerminalTabComponent, MultifocusService } from 'tabby-terminal'
import { SidebarPlusI18nService } from './i18n'

type Terminal = BaseTerminalTabComponent<any>

const layoutCommands = new Set([
    'split-left', 'split-right', 'split-top', 'split-bottom', 'close-pane', 'close-tab',
    'combine-tabs', 'explode-tab', 'rearrange-panes', 'pane-maximize', 'switch-profile',
    'pane-increase-horizontal', 'pane-decrease-horizontal', 'pane-increase-vertical', 'pane-decrease-vertical',
    'restart-tab', 'restart-ssh-session', 'disconnect-tab', 'reconnect-tab',
])

// Tabby has no cancellable tab command event. Keep overrides instance-local
// and restore inherited methods as well as any earlier plugin's own method.
export function overrideMethod<T, K extends keyof T> (scope: Subscription, owner: T, key: K, replacement: T[K]): void {
    const original = Object.getOwnPropertyDescriptor(owner, key)
    owner[key] = replacement
    scope.add(() => {
        if (owner[key] === replacement) {
            if (original) {
                Object.defineProperty(owner, key, original)
            } else {
                delete owner[key]
            }
        }
    })
}

// xterm also writes focus, mouse, cursor position and device reports to the
// PTY. Those belong to the originating terminal, even when it has focus.
function isTerminalReport (data: string|Buffer): boolean {
    const prefix = data.slice(0, 64).toString()
    return /^\x1b(?:\[(?:[IO]$|M|<\d+;|[?>=]|\d+;\d+R$|\d+n$)|\]|P)/.test(prefix)
}

@Injectable({ providedIn: 'root' })
export class PaneBroadcastService implements OnDestroy {
    private integration: Subscription|null = null
    private session: Subscription|null = null
    private split: SplitTabComponent|null = null
    private readonly selected = new Set<Terminal>()
    readonly changed$ = new Subject<void>()

    constructor (
        private app: AppService,
        private native: MultifocusService,
        private notifications: NotificationsService,
        private i18n: SidebarPlusI18nService,
        @Inject(TabContextMenuItemProvider) private providers: TabContextMenuItemProvider[],
    ) { }

    get active (): boolean { return !!this.split }
    get count (): number { return this.selected.size }

    get visible (): boolean {
        const tab = this.app.activeTab
        return tab instanceof SplitTabComponent && tab.getAllTabs().length > 1
    }

    get available (): boolean {
        return this.terminals(this.app.activeTab).length >= 2
    }

    get title (): string {
        if (this.active) {
            return this.i18n.t('Stop synchronized input and unlock the layout')
        }
        return this.available
            ? this.i18n.t('Synchronize input across panes')
            : this.i18n.t('Open at least two connected terminal panes in the same tab')
    }

    private terminals (tab: BaseTabComponent|null): Terminal[] {
        if (!(tab instanceof SplitTabComponent)) {
            return []
        }
        const panes = tab.getAllTabs()
        const ready = (p: BaseTabComponent): p is Terminal =>
            p instanceof BaseTerminalTabComponent && !!p.frontend && !!p.session?.open
        return panes.every(ready) ? panes : []
    }

    locks (tab: BaseTabComponent): boolean {
        return this.active && (tab === this.split || tab.parent === this.split)
    }

    blocksHotkey (id: string): boolean {
        return this.active && layoutCommands.has(id)
    }

    sync (enabled: boolean): void {
        if (!enabled) {
            this.stop()
            this.integration?.unsubscribe()
            this.integration = null
            return
        }
        if (this.integration) {
            return
        }
        const scope = this.integration = new Subscription()
        // Both native commands use the same service, including user-defined
        // shortcuts. Never leave the old whole-window broadcaster running.
        overrideMethod(scope, this.native, 'focusAllTabs', () => this.toggle())
        overrideMethod(scope, this.native, 'focusAllPanes', () => this.toggle())
        for (const provider of this.providers) {
            const getItems = provider.getItems.bind(provider)
            overrideMethod(scope, provider, 'getItems', async (tab, header) => {
                const items = await getItems(tab, header)
                return this.menuItems(tab, items)
            })
        }
    }

    // These sections also feed Tabby's command palette. Keep other tabs'
    // menus usable and match the host's own translations in every locale.
    private menuItems (tab: BaseTabComponent, items: MenuItemOptions[]): MenuItemOptions[] {
        if (!items.length) {
            return items
        }
        const locked = this.locks(tab)
        const blocked = locked
            ? ['Close', 'Split', 'Switch profile', 'Disconnect', 'Reconnect'].map(key => this.i18n.t(key))
            : []
        const [tabs, panes] = ['Focus all tabs', 'Focus all panes'].map(key => this.i18n.t(key))
        const result: MenuItemOptions[] = []
        for (const item of items) {
            if (item.label === tabs || item.label === panes) {
                if (item.label === tabs && (tab === this.app.activeTab || tab.parent === this.app.activeTab) && this.visible) {
                    result.push({
                        label: this.active ? this.i18n.t('Stop synchronized input') : this.i18n.t('Synchronize input across panes'),
                        enabled: this.active || this.available,
                        click: () => {
                            if (tab === this.app.activeTab || tab.parent === this.app.activeTab) {
                                this.toggle()
                            }
                        },
                    })
                }
            } else if (blocked.includes(item.label)) {
                result.push({ ...item, enabled: false })
            } else {
                result.push(item)
            }
        }
        return result
    }

    toggle (): void {
        const split = this.app.activeTab
        if (this.active) {
            this.stop()
        } else {
            const panes = this.terminals(split)
            if (!this.integration || !(split instanceof SplitTabComponent) || panes.length < 2) {
                this.notifications.notice(this.title)
                return
            }
            try {
                this.start(split, panes)
            } catch (error) {
                // A toolbar can disappear during startup. Never leave a
                // partially connected broadcast running without its controls.
                this.stop()
                throw error
            }
        }
        const focused = split instanceof SplitTabComponent && split.getFocusedTab()
        if (focused instanceof BaseTerminalTabComponent) {
            focused.frontend?.focus()
        }
    }

    private start (split: SplitTabComponent, panes: Terminal[]): void {
        this.native.cancel()
        const scope = this.session = new Subscription()
        this.split = split
        const maximized = split.getMaximizedTab()
        if (maximized) {
            split.maximize(null)
            scope.add(() => {
                if (split.getAllTabs().includes(maximized)) {
                    split.maximize(maximized)
                }
            })
        }
        const stop = () => this.stop()
        scope.add(this.app.activeTabChange$.subscribe(tab => {
            if (tab !== split) {
                stop()
            }
        }))
        scope.add(split.tabRemoved$.subscribe(stop))
        scope.add(split.tabAdded$.subscribe(stop))
        scope.add(split.destroyed$.subscribe(stop))
        this.lockLayout(scope, split)
        for (const pane of panes) {
            this.selected.add(pane)
            this.mountControl(scope, pane)
            scope.add(pane.destroyed$.subscribe(stop))
            scope.add(pane.sessionChanged$.subscribe(stop))
            scope.add(pane.session.closed$.subscribe(stop))
            // sendInput is shared by the frontend, confirmed paste and
            // terminal shortcuts. Only the focused participant can fan out.
            const send = pane.sendInput.bind(pane)
            overrideMethod(scope, pane, 'sendInput', data => {
                send(data)
                if (this.split !== split || this.app.activeTab !== split || split.getFocusedTab() !== pane
                    || !this.selected.has(pane) || isTerminalReport(data)) {
                    return
                }
                for (const target of this.selected) {
                    if (target !== pane && target.session?.open && target.parent === split) {
                        target.sendInput(data)
                    }
                }
            })
        }
        this.changed$.next()
    }

    private lockLayout (scope: Subscription, split: SplitTabComponent): void {
        // Guard the native actions themselves, including commands queued
        // before entry. A real process exit must still be allowed to destroy
        // the pane and end the mode.
        overrideMethod(scope, split, 'splitTab', async () => null)
        overrideMethod(scope, split, 'onTabDropped', () => {})
        const explode = this.app.explodeTab.bind(this.app)
        overrideMethod(scope, this.app, 'explodeTab', tab => tab === split ? [] : explode(tab))
        // Combining into any destination would also drain the locked split.
        overrideMethod(scope, this.app, 'combineTabsInto', () => {})
        const close = this.app.closeTab.bind(this.app)
        overrideMethod(scope, this.app, 'closeTab', async (tab, check?, ignorePinned?) => {
            if (!this.locks(tab)) {
                await close(tab, check, ignorePinned)
            }
        })
        document.body.classList.add('sp-broadcasting')
        scope.add(() => document.body.classList.remove('sp-broadcasting'))
    }

    private mountControl (scope: Subscription, pane: Terminal): void {
        const root: HTMLElement = pane.element.nativeElement
        const handle = root.querySelector<HTMLElement>('terminal-toolbar .drag-handle')
        // Local and serial terminals can have no toolbar. Use the same
        // spacer as a pinned Tabby toolbar to keep the first row readable.
        const container = handle?.parentElement ?? root.querySelector('.terminal-toolbar-spacer') ?? root
        const label = document.createElement('label')
        label.className = 'sp-sync-switch'
        const check = document.createElement('input')
        check.type = 'checkbox'
        check.checked = true
        label.title = this.i18n.t('Include this pane in synchronized input')
        check.setAttribute('aria-label', label.title)
        const icon = document.createElement('i')
        icon.className = 'fas fa-broadcast-tower'
        icon.setAttribute('aria-hidden', 'true')
        label.append(check, icon)
        label.addEventListener('mousedown', event => event.preventDefault())
        label.addEventListener('click', event => event.stopPropagation())
        check.addEventListener('change', () => {
            if (check.checked) {
                this.selected.add(pane)
            } else {
                this.selected.delete(pane)
            }
            root.classList.toggle('sp-sync-selected', check.checked)
            const focused = this.split?.getFocusedTab()
            if (focused instanceof BaseTerminalTabComponent) {
                focused.frontend?.focus()
            }
            this.changed$.next()
        })
        container.insertBefore(label, handle ?? container.firstChild)
        root.classList.add('sp-sync-pane', 'sp-sync-selected')
        scope.add(() => {
            root.classList.remove('sp-sync-pane', 'sp-sync-selected')
            label.remove()
        })
    }

    private stop (): void {
        if (!this.session) {
            return
        }
        const scope = this.session
        this.session = null
        this.split = null
        this.selected.clear()
        scope.unsubscribe()
        this.changed$.next()
    }

    ngOnDestroy (): void {
        this.sync(false)
        this.changed$.complete()
    }
}
