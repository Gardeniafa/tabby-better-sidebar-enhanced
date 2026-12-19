import { Injectable, OnDestroy } from '@angular/core'
import { AppService, BaseTabComponent, ConfigService, HotkeysService } from 'tabby-core'
import { Subscription } from 'rxjs'
import { overrideMethod, PaneBroadcastService } from './paneBroadcast.service'
import { TabIndices } from './tabIndices'

@Injectable({ providedIn: 'root' })
export class SessionControlsService implements OnDestroy {
    private readonly numbers = new TabIndices<BaseTabComponent>()
    private bindings: Subscription|null = null

    constructor (
        private config: ConfigService,
        private app: AppService,
        private hotkeys: HotkeysService,
        public broadcast: PaneBroadcastService,
    ) { }

    get showTabControls (): boolean {
        const location = this.config.store.appearance?.tabsLocation
        return (this.config.store.sidebarPlus?.groupTabsByFolder ?? true)
            && location !== 'left' && location !== 'right'
    }

    get autoGroup (): boolean {
        return this.config.store.sidebarPlus.autoGroupNewSessions ?? true
    }

    setAutoGroup (value: boolean): void {
        this.config.store.sidebarPlus.autoGroupNewSessions = value
        void this.config.save()
    }

    get fixedIndices (): boolean {
        return this.config.store.sidebarPlus.fixedTabIndices ?? false
    }

    setFixedIndices (value: boolean): void {
        this.config.store.sidebarPlus.fixedTabIndices = value
        void this.config.save()
    }

    numberOf (tab: BaseTabComponent): number {
        return this.numbers.numberOf(tab) ?? this.app.tabs.indexOf(tab) + 1
    }

    sync (enabled: boolean): void {
        this.broadcast.sync(enabled)
        const updateNumbers = () => this.numbers.sync(enabled && this.showTabControls && this.fixedIndices ? this.app.tabs : [])
        updateNumbers()
        if (!enabled) {
            this.bindings?.unsubscribe()
            this.bindings = null
            return
        }
        if (this.bindings) {
            return
        }
        const scope = this.bindings = this.app.tabsChanged$.subscribe(updateNumbers)
        // The hotkey observable cannot cancel a native command. Remap its
        // ID before dispatch, preserving partial matches for xterm so that
        // a blocked shortcut is still consumed instead of typed into a PTY.
        const match = this.hotkeys.matchActiveHotkey.bind(this.hotkeys)
        let consumed: string|null = null
        overrideMethod(scope, this.hotkeys, 'matchActiveHotkey', partial => {
            // xterm asks again with partial=true immediately after dispatch.
            // Tabby can return null there for a single-stroke match at index
            // zero, leaking e.g. Escape + Tab from Ctrl+Alt+Shift+I.
            if (partial && consumed) {
                return consumed
            }
            const id = match(partial)
            if (!id || partial) {
                return id
            }
            const blocked = this.broadcast.blocksHotkey(id)
            if (blocked || id === 'focus-all-tabs' || id === 'pane-focus-all') {
                consumed = id
                queueMicrotask(() => { consumed = null })
                return blocked ? 'sidebar-plus-layout-locked' : id
            }
            return this.showTabControls && this.fixedIndices ? this.numbers.hotkey(id, this.app.tabs) : id
        })
    }

    ngOnDestroy (): void {
        this.sync(false)
    }
}
