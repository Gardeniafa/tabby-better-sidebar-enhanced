import { Injectable, OnDestroy } from '@angular/core'
import { AppService, BaseTabComponent, ConfigService, HotkeysService } from 'tabby-core'
import { Subscription } from 'rxjs'
import { TabIndices } from './tabIndices'

@Injectable({ providedIn: 'root' })
export class SessionControlsService implements OnDestroy {
    private readonly numbers = new TabIndices<BaseTabComponent>()
    private bindings: Subscription|null = null

    constructor (
        private config: ConfigService,
        private app: AppService,
        private hotkeys: HotkeysService,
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
        if (!enabled || !this.showTabControls || !this.fixedIndices) {
            this.bindings?.unsubscribe()
            this.bindings = null
            this.numbers.sync([])
            return
        }
        if (this.bindings) {
            return
        }
        this.numbers.sync(this.app.tabs)
        this.bindings = this.app.tabsChanged$.subscribe(() => this.numbers.sync(this.app.tabs))
        // Tabby's hotkey observable runs after the native positional lookup
        // and cannot cancel it. Translate just the matched tab number first.
        const original = this.hotkeys.matchActiveHotkey
        const match = (partial?: boolean) => {
            const id = original.call(this.hotkeys, partial)
            return id && !partial ? this.numbers.hotkey(id, this.app.tabs) : id
        }
        this.hotkeys.matchActiveHotkey = match
        this.bindings.add(() => {
            if (this.hotkeys.matchActiveHotkey === match) {
                this.hotkeys.matchActiveHotkey = original
            }
        })
    }

    ngOnDestroy (): void {
        this.bindings?.unsubscribe()
    }
}
