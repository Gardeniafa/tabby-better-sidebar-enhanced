import './groupedTabs.component.scss'
import { CdkDragDrop, CdkDragMove } from '@angular/cdk/drag-drop'
import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    ElementRef,
    HostListener,
    Inject,
    OnDestroy,
    OnInit,
    Optional,
} from '@angular/core'
import { Subscription } from 'rxjs'
import {
    AppService,
    BaseTabComponent,
    ConfigService,
    MenuItemOptions,
    PartialProfileGroup,
    PlatformService,
    ProfileGroup,
    ProfilesService,
    SplitTabComponent,
    TabContextMenuItemProvider,
} from 'tabby-core'
import { clampInViewport } from '../viewport'
import { SessionControlsService } from '../sessionControls.service'
import { SidebarPlusI18nService } from '../i18n'
import { commonSource, groupExitSide, groupPalette, SessionGroups, tabDropAction, UNGROUPED_ID, validColor } from '../sessionGroups'

interface GroupedTabsView {
    id: string
    name: string
    color: string|null
    foreground: string|null
    pure: boolean
    collapsed: boolean
    tabs: BaseTabComponent[]
}

interface TabRuntimeState {
    progress: number|null
    activity: boolean
    subscriptions: Subscription
}

interface StripDrop {
    element: HTMLElement
    action: 'before'|'after'|'stack'|'join'|'left'|'right'
    group: GroupedTabsView
    target?: BaseTabComponent
}

const COLLAPSED_STORAGE_KEY = 'sidebarPlusCollapsedTabGroups'
const GROUP_ORDER_STORAGE_KEY = 'sidebarPlusTabGroupOrder'

// The strip is a view over live tabs. Profile groups are read-only inputs.
@Component({
    selector: 'sidebar-plus-grouped-tabs',
    // Tabby load-time plugin bundles cannot fetch template/style files at
    // runtime (JIT has no resource loader): both are inlined by webpack.
    template: require('./groupedTabs.component.pug'),
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SidebarPlusGroupedTabsComponent implements OnInit, OnDestroy {
    readonly ungroupedId = UNGROUPED_ID
    readonly closingGroupIds = new Set<string>()
    groups: GroupedTabsView[] = []
    tooltipTab: BaseTabComponent|null = null
    tooltipX = 0
    tooltipY = 0

    private subscriptions = new Subscription()
    sessions!: SessionGroups<BaseTabComponent>
    palette: string[] = []
    editor: { id: string, name: string, initial: string, color: string, x: number, y: number }|null = null
    private tabStates = new Map<BaseTabComponent, TabRuntimeState>()
    private groupOrderOverride: string[] = []
    private collapsedIds = new Set<string>()
    private editingNewGroup: string|null = null
    private refreshQueued = false
    private refreshToken = 0
    private destroyed = false
    private tooltipTimer: number|null = null
    private scrollFrame: number|null = null
    private dragging = false
    leavingGroup = false
    private groupDragClickBlockedUntil = 0
    private contextMenuProviders: TabContextMenuItemProvider[]

    constructor (
        public app: AppService,
        public config: ConfigService,
        public controls: SessionControlsService,
        private i18n: SidebarPlusI18nService,
        private profilesService: ProfilesService,
        private platform: PlatformService,
        private cdr: ChangeDetectorRef,
        private host: ElementRef<HTMLElement>,
        @Optional() @Inject(TabContextMenuItemProvider) contextMenuProviders: TabContextMenuItemProvider[]|null,
    ) {
        this.contextMenuProviders = (contextMenuProviders ?? []).sort((a, b) => a.weight - b.weight)
        this.loadCollapsed()
        this.loadGroupOrder()
    }

    ngOnInit (): void {
        this.subscriptions.add(this.controls.broadcast.changed$.subscribe(() => this.cdr.markForCheck()))
        this.subscriptions.add(this.app.tabsChanged$.subscribe(() => this.scheduleRefresh()))
        this.subscriptions.add(this.app.tabDragActive$.subscribe(tab => {
            // CDK measures the receiving strip as the drag starts. Include
            // spare title-bar space when pulling a pane back into the strip.
            this.host.nativeElement.classList.toggle('sp-receive-pane', tab?.parent instanceof SplitTabComponent)
        }))
        // 选中状态变了不需要重建分组，但 OnPush 视图要重新检查。
        this.subscriptions.add(this.app.activeTabChange$.subscribe(tab => {
            if (tab) {
                this.expandGroupOf(tab)
            }
            this.cdr.markForCheck()
            this.scheduleActiveTabScroll()
        }))
        this.subscriptions.add(this.config.changed$.subscribe(() => this.scheduleRefresh()))
        this.scheduleRefresh()
    }

    ngOnDestroy (): void {
        this.destroyed = true
        this.refreshToken++
        this.subscriptions.unsubscribe()
        this.hideTooltip()
        if (this.scrollFrame !== null) {
            window.cancelAnimationFrame(this.scrollFrame)
            this.scrollFrame = null
        }
        for (const state of this.tabStates.values()) {
            state.subscriptions.unsubscribe()
        }
        this.tabStates.clear()
    }

    toggleGroup (group: GroupedTabsView, event: MouseEvent): void {
        event.preventDefault()
        if (performance.now() < this.groupDragClickBlockedUntil) {
            return
        }
        this.hideTooltip()
        group.collapsed = !group.collapsed
        if (group.collapsed) {
            this.collapsedIds.add(group.id)
        } else {
            this.collapsedIds.delete(group.id)
        }
        this.saveCollapsed()
        this.cdr.markForCheck()
        if (group.collapsed && group.tabs.includes(this.app.activeTab)) {
            // 收起当前组时，优先切换到右侧可见标签，其次是左侧。
            const index = this.groups.indexOf(group)
            const nextGroup = this.groups.slice(index + 1).find(entry => !entry.collapsed)
                ?? this.groups.slice(0, index).reverse().find(entry => !entry.collapsed)
            if (nextGroup) {
                this.app.selectTab(nextGroup.tabs[this.groups.indexOf(nextGroup) > index ? 0 : nextGroup.tabs.length - 1])
            }
        }
    }

    get canCloseEditedGroup (): boolean {
        const group = this.groups.find(g => g.id === this.editor?.id)
        return !!group && !this.closingGroupIds.has(group.id) && !group.tabs.some(tab => this.controls.broadcast.locks(tab))
    }

    async closeGroup (): Promise<void> {
        const group = this.groups.find(g => g.id === this.editor?.id)
        if (!group || !this.canCloseEditedGroup) {
            return
        }
        this.editor = null
        this.hideTooltip()
        this.closingGroupIds.add(group.id)
        try {
            // 使用点击时的快照，逐个保留会话关闭确认；取消后停止关闭后续标签。
            for (const tab of [...group.tabs]) {
                if (this.destroyed || this.sessions.idOf(tab) !== group.id || !this.app.tabs.includes(tab)) {
                    break
                }
                await this.app.closeTab(tab, true, true)
                if (this.destroyed || this.app.tabs.includes(tab)) {
                    break
                }
            }
        } finally {
            this.closingGroupIds.delete(group.id)
            if (!this.destroyed) {
                this.cdr.markForCheck()
            }
        }
    }

    indexOf (tab: BaseTabComponent): number {
        return this.app.tabs.indexOf(tab)
    }

    get allowCrossGroupDrag (): boolean {
        return this.config.store.sidebarPlus?.groupTabsCrossGroupDrag ?? true
    }

    onGroupHeaderKeyDown (event: KeyboardEvent, group: GroupedTabsView): void {
        if (event.ctrlKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
            event.preventDefault()
            event.stopPropagation()
            this.moveGroupBy(group.id, event.key === 'ArrowLeft' ? -1 : 1)
            return
        }
        this.navigateTabStrip(event)
    }

    onGroupDragStarted (): void {
        this.dragging = true
        this.hideTooltip()
        this.groupDragClickBlockedUntil = Number.POSITIVE_INFINITY
    }

    onGroupDragEnded (): void {
        this.dragging = false
        this.groupDragClickBlockedUntil = performance.now() + 250
    }

    onTabDragStarted (tab: BaseTabComponent): void {
        this.dragging = true
        this.hideTooltip()
        const host = this.host.nativeElement
        const bounds = host.getBoundingClientRect()
        const top = bounds.top < window.innerHeight / 2
        host.style.setProperty('--sp-hint-y', (top ? bounds.bottom + 8 : bounds.top - 8) + 'px')
        host.classList.toggle('sp-hint-above', !top)
        // Native drop zones expect the actual top-level tab as CDK data.
        // Select on click only, so the destination stays visible during drag.
        this.app.emitTabDragStarted(tab)
    }

    stacking: { source: BaseTabComponent, target: BaseTabComponent }|null = null
    private dropMarker: HTMLElement|null = null

    private stripTarget (tab: BaseTabComponent, point: { x: number, y: number }, dx: number): StripDrop|null {
        const host = this.host.nativeElement
        const band = host.getBoundingClientRect()
        if (point.y < band.top || point.y > band.bottom) {
            return null
        }
        const hit = document.elementFromPoint(point.x, point.y)
        const source = this.groups.find(g => g.tabs.includes(tab))
        const element = hit?.closest<HTMLElement>('.sp-tab')
        if (element && host.contains(element)) {
            const target = this.app.tabs[Number(element.dataset.tabIndex)]
            const group = this.groups.find(g => g.tabs.includes(target))
            if (!group || this.closingGroupIds.has(group.id) || (source && source.id !== group.id && !this.allowCrossGroupDrag)) {
                return null
            }
            if (target !== tab) {
                const rect = element.getBoundingClientRect()
                const stack = !!source && this.allowCrossGroupDrag && group.id === UNGROUPED_ID
                return { group, target, element, action: tabDropAction((point.x - rect.left) / rect.width, stack) }
            }
        }
        if (!source || this.allowCrossGroupDrag) {
            const header = hit?.closest<HTMLElement>('.sp-tab-group-label')
            const group = this.groups.find(g => g.id === header?.parentElement?.dataset.groupId)
            if (header && group && group !== source && !this.closingGroupIds.has(group.id)) {
                return { group, element: header, action: 'join' }
            }
        }
        if (source && source.id !== UNGROUPED_ID && this.allowCrossGroupDrag) {
            const row = host.querySelectorAll<HTMLElement>('.sp-tab-group')[this.groups.indexOf(source)]
            const tabs = row?.querySelector<HTMLElement>('.sp-tab-group-tabs')
            if (tabs) {
                const side = groupExitSide(point.x, dx, tabs.getBoundingClientRect(),
                    tab === source.tabs[0], tab === source.tabs[source.tabs.length - 1])
                if (side) {
                    return { group: source, action: side, element: row }
                }
            }
        }
        return null
    }

    onTabDragMoved (event: CdkDragMove<BaseTabComponent>): void {
        const tab = event.source.data
        const hit = this.stripTarget(tab, event.pointerPosition, event.distance.x)
        if (this.dropMarker && this.dropMarker !== hit?.element) {
            delete this.dropMarker.dataset.dropAction
        }
        this.dropMarker = hit?.element ?? null
        this.stacking = hit?.action === 'stack' ? { source: tab, target: hit.target! } : null
        this.leavingGroup = hit?.action === 'left' || hit?.action === 'right'
        if (hit) {
            hit.element.dataset.dropAction = hit.action
        }
    }

    onTabDragEnded (): void {
        if (this.dropMarker) {
            delete this.dropMarker.dataset.dropAction
            this.dropMarker = null
        }
        this.stacking = null
        this.leavingGroup = false
        this.dragging = false
        // CDK emits ended before dropped. Keep the native zones alive through
        // the drop, including the split's adoption of the source tab.
        setTimeout(() => {
            this.app.emitTabDragEnded()
            this.app.emitTabsChanged()
        })
    }

    /** 从侧边栏、活动会话或快捷键选中一个被收起的标签时，把它的组展开。 */
    private expandGroupOf (tab: BaseTabComponent): void {
        const groupId = this.sessions.idOf(tab)
        if (!groupId) {
            return
        }
        const group = this.groups.find(entry => entry.id === groupId)
        if (!group?.collapsed || this.closingGroupIds.has(groupId)) {
            return
        }
        group.collapsed = false
        this.collapsedIds.delete(groupId)
        this.saveCollapsed()
    }

    tabState (tab: BaseTabComponent): TabRuntimeState|undefined {
        return this.tabStates.get(tab)
    }

    async onTabContextMenu (event: MouseEvent, tab: BaseTabComponent): Promise<void> {
        this.hideTooltip()
        event.preventDefault()
        event.stopPropagation()
        const current = this.sessions.idOf(tab)
        const submenu: MenuItemOptions[] = [{
            label: this.i18n.t('New session group'),
            click: () => {
                if (this.app.tabs.includes(tab)) {
                    this.editingNewGroup = this.sessions.create(tab)
                    this.scheduleRefresh()
                }
            },
        }]
        for (const group of this.groups) {
            if (group.id !== UNGROUPED_ID && group.id !== current) {
                submenu.push({ label: group.name, click: () => this.moveTab(tab, group.id) })
            }
        }
        const items: MenuItemOptions[] = [{ label: this.i18n.t('Add to group'), submenu }]
        if (current && current !== UNGROUPED_ID) {
            items.push({ label: this.i18n.t('Remove from group'), click: () => this.moveTab(tab, UNGROUPED_ID) })
        }
        items.push({ type: 'separator' }, ...await this.buildContextMenu(tab))
        if (!this.destroyed) {
            await this.platform.popupContextMenu(items, event)
        }
    }

    onTabMouseUp (event: MouseEvent, tab: BaseTabComponent): void {
        // 中键关闭，和原生标签一致。
        if (event.button === 1) {
            event.preventDefault()
            event.stopPropagation()
            void this.app.closeTab(tab, true)
        }
    }

    onTabClose (event: MouseEvent, tab: BaseTabComponent): void {
        event.preventDefault()
        event.stopPropagation()
        this.hideTooltip()
        void this.app.closeTab(tab, true)
    }

    /** 鼠标滚轮在标签条上时横向滚动，省得去找细滚动条。 */
    onWheel (event: WheelEvent): void {
        this.hideTooltip()
        if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) {
            return
        }
        const element = event.currentTarget as HTMLElement
        if (element.scrollWidth <= element.clientWidth) {
            return
        }
        element.scrollLeft += event.deltaY
        event.preventDefault()
    }

    /** 悬停后在标签下方显示完整标题，拖动期间不弹出。 */
    onTabMouseEnter (event: MouseEvent, tab: BaseTabComponent): void {
        this.hideTooltip()
        if (this.dragging || this.editor) {
            return
        }
        const target = event.currentTarget as HTMLElement
        this.tooltipTimer = window.setTimeout(() => {
            this.tooltipTimer = null
            const rect = target.getBoundingClientRect()
            this.tooltipX = Math.max(150, Math.min(window.innerWidth - 150, rect.left + rect.width / 2))
            this.tooltipY = rect.bottom + 72 < window.innerHeight ? rect.bottom + 8 : Math.max(4, rect.top - 64)
            this.tooltipTab = tab
            this.cdr.markForCheck()
        }, 650)
    }

    onTabMouseLeave (): void {
        this.hideTooltip()
    }

    hideTooltip (): void {
        if (this.tooltipTimer !== null) {
            window.clearTimeout(this.tooltipTimer)
            this.tooltipTimer = null
        }
        if (this.tooltipTab) {
            this.tooltipTab = null
            if (!this.destroyed) {
                this.cdr.markForCheck()
            }
        }
    }

    onTabDoubleClick (event: MouseEvent, tab: BaseTabComponent): void {
        event.stopPropagation()
        void this.app.renameTab(tab)
    }

    onStripDrop (event: CdkDragDrop<unknown>): void {
        const item: BaseTabComponent|string = event.item.data
        const { x, y } = event.dropPoint
        if (typeof item === 'string') {
            // The shared CDK list contains group handles and individual tabs.
            // Its item index is not a group index.
            const row = document.elementFromPoint(x, y)?.closest('.sp-tab-group')
            const rows = this.host.nativeElement.querySelectorAll('.sp-tab-group')
            const index = Array.from(rows).indexOf(row)
            if (event.isPointerOverContainer && index >= 0) {
                this.moveGroupToIndex(item, index)
            }
            return
        }

        if (this.controls.broadcast.active) {
            return
        }
        const drop = this.stripTarget(item, event.dropPoint, event.distance.x)
        let tab = item
        if (!this.app.tabs.includes(tab)) {
            const parent = tab.parent
            if (!event.isPointerOverContainer || !(parent instanceof SplitTabComponent)
                || !this.app.tabs.includes(parent) || !parent.getAllTabs().includes(tab) || parent.getAllTabs().length < 2) {
                return
            }
            // Move the live pane. Tabby owns its view, focus and PTY.
            parent.removeTab(tab)
            tab = this.app.wrapAndAddTab(tab)
            if (!drop) {
                this.sessions.move(tab, UNGROUPED_ID)
                this.scheduleRefresh()
                return
            }
        }
        if (!drop) {
            return
        }
        const { action, target, group } = drop
        if (action === 'join') {
            this.moveTab(tab, group.id)
        } else if (action === 'left' || action === 'right') {
            this.sessions.move(tab, UNGROUPED_ID)
            const order = this.groups.flatMap(g => g.tabs)
            const edge = action === 'left' ? group.tabs[0] : group.tabs[group.tabs.length - 1]
            if (edge !== tab) {
                order.splice(order.indexOf(tab), 1)
                order.splice(order.indexOf(edge) + Number(action === 'right'), 0, tab)
            }
            this.applyTabOrder(order)
        } else if (target && this.app.tabs.includes(target)) {
            if (action === 'stack') {
                const id = this.sessions.create(target)
                this.sessions.move(tab, id)
                this.editingNewGroup = id
            } else {
                this.sessions.move(tab, group.id)
            }
            const order = this.groups.flatMap(g => g.tabs).filter(t => t !== tab)
            order.splice(order.indexOf(target) + Number(action !== 'before'), 0, tab)
            this.applyTabOrder(order)
        }
    }

    private moveTab (tab: BaseTabComponent, id: string): void {
        if (!this.app.tabs.includes(tab) || this.closingGroupIds.has(id)) {
            return
        }
        const target = this.groups.find(g => g.id === id)
        if (!target && id !== UNGROUPED_ID) {
            return
        }
        this.sessions.move(tab, id)
        this.expandGroupOf(tab)
        const order = this.groups.flatMap(g => g.tabs).filter(t => t !== tab)
        const last = target?.tabs[target.tabs.length - 1]
        order.splice(last ? order.indexOf(last) + 1 : order.length, 0, tab)
        this.applyTabOrder(order)
        this.scheduleActiveTabScroll()
    }

    openEditor (event: MouseEvent, group: GroupedTabsView): void {
        event.preventDefault()
        event.stopPropagation()
        this.hideTooltip()
        this.editGroup(event.currentTarget as HTMLElement, group)
    }

    private editGroup (element: HTMLElement, group: GroupedTabsView): void {
        const rect = element.getBoundingClientRect()
        this.editor = {
            id: group.id, name: group.name, initial: group.name, color: group.color!,
            x: rect.left, y: rect.bottom + 6,
        }
        this.cdr.detectChanges()
        const panel = this.host.nativeElement.querySelector<HTMLElement>('.sp-group-editor')
        if (panel) {
            const height = panel.getBoundingClientRect().height
            const y = rect.bottom + height + 12 <= window.innerHeight ? rect.bottom + 6 : rect.top - height - 6
            Object.assign(this.editor, clampInViewport(panel, rect.left, y, 0))
            this.cdr.detectChanges()
        }
        window.requestAnimationFrame(() => {
            const input = this.host.nativeElement.querySelector<HTMLInputElement>('.sp-group-editor input[type=text]')
            input?.focus({ preventScroll: true })
            input?.select()
        })
    }

    @HostListener('document:mousedown', ['$event'])
    dismissEditor (event: MouseEvent): void {
        if (this.editor && !(event.target as Element).closest('.sp-group-editor')) {
            this.commitName()
            this.editor = null
        }
    }

    submitName (event: KeyboardEvent): void {
        if (!event.isComposing) {
            event.preventDefault()
            this.commitName()
            this.editor = null
        }
    }

    commitName (): void {
        const editor = this.editor
        if (editor && editor.name.trim() && editor.name.trim() !== editor.initial) {
            this.sessions.rename(editor.id, editor.name)
            editor.initial = editor.name = editor.name.trim()
            this.scheduleRefresh()
        }
    }

    setGroupColor (color?: string): void {
        if (!this.editor) {
            return
        }
        this.sessions.recolor(this.editor.id, color)
        this.scheduleRefresh()
    }

    dissolveGroup (): void {
        const group = this.groups.find(g => g.id === this.editor?.id)
        this.editor = null
        for (const tab of group?.tabs ?? []) {
            this.sessions.move(tab, UNGROUPED_ID)
        }
        this.scheduleRefresh()
    }

    onTabKeyDown (event: KeyboardEvent, group: GroupedTabsView, tab: BaseTabComponent): void {
        if (event.ctrlKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
            event.preventDefault()
            event.stopPropagation()
            this.moveTabWithinGroup(group, tab, group.tabs.indexOf(tab) + (event.key === 'ArrowLeft' ? -1 : 1))
            return
        }
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            event.stopPropagation()
            this.app.selectTab(tab)
        } else {
            this.navigateTabStrip(event)
        }
    }

    canCloseTab (tab: BaseTabComponent): boolean {
        return !this.config.store.terminal.hideCloseButton && !tab.effectivelyPinned && !this.controls.broadcast.locks(tab)
    }

    showProfileIcon (tab: BaseTabComponent): boolean {
        return this.config.store.terminal.showTabProfileIcon && !!tab.icon
    }

    trackGroup (_index: number, group: GroupedTabsView): string|BaseTabComponent {
        return group.id === UNGROUPED_ID ? group.tabs[0] : group.id
    }

    trackTab (_index: number, tab: BaseTabComponent): BaseTabComponent {
        return tab
    }

    private async buildContextMenu (tab: BaseTabComponent): Promise<MenuItemOptions[]> {
        let items: MenuItemOptions[] = []
        for (const section of await Promise.all(this.contextMenuProviders.map(x => x.getItems(tab, true)))) {
            items.push({ type: 'separator' })
            items = items.concat(section)
        }
        if (tab instanceof SplitTabComponent) {
            const focused = tab.getFocusedTab()
            if (focused) {
                for (let section of await Promise.all(this.contextMenuProviders.map(x => x.getItems(focused, true)))) {
                    section = section.filter(item => !items.some(existing => existing.label === item.label))
                    if (section.length) {
                        items.push({ type: 'separator' })
                        items = items.concat(section)
                    }
                }
            }
        }
        return items.slice(1)
    }

    private scheduleRefresh (): void {
        if (this.destroyed || this.refreshQueued) {
            return
        }
        this.refreshQueued = true
        queueMicrotask(() => {
            this.refreshQueued = false
            void this.refresh()
        })
    }

    private async refresh (): Promise<void> {
        if (this.destroyed) {
            return
        }
        const token = ++this.refreshToken
        let meta: PartialProfileGroup<ProfileGroup>[]
        try {
            meta = await this.profilesService.getProfileGroups()
        } catch (error) {
            if (!this.destroyed) {
                console.error('[tabby-better-sidebar] Could not read profile groups for the tab bar:', error)
            }
            return
        }
        // 两组刷新重叠时（例如切换 workspace 同时 config 又保存），只提交最新一次。
        if (token !== this.refreshToken) {
            return
        }
        const profiles = new Map(meta.map(g => [g.id, g]))
        const saved = new Map<string, string>((this.config.store.profiles ?? []).map(p => [p.id, p.group]))
        const activeTab = this.app.activeTab
        const revealActiveTab = activeTab && !this.tabStates.has(activeTab)
        const sources = new Map<BaseTabComponent, string|null|undefined>()
        for (const tab of this.app.tabs) {
            const panes = tab instanceof SplitTabComponent ? tab.getAllTabs() : [tab]
            sources.set(tab, commonSource(panes.map(pane => {
                const profile = (pane as { profile?: { id?: string, group?: string } }).profile
                const id = profile?.id && saved.has(profile.id) ? saved.get(profile.id) : profile?.group
                return id && profiles.has(id) ? id : null
            })))
            this.ensureTabState(tab)
        }
        this.pruneTabStates(new Set(this.app.tabs))
        this.palette = groupPalette(this.config.store.sidebarPlus.sessionGroupPalette)
        const groups = this.sessions.sync(sources, this.controls.autoGroup).map(entry => {
            const loose = entry.id === UNGROUPED_ID
            const profile = profiles.get(entry.pureId)
            const color = loose ? null : entry.color ?? (validColor(profile?.color)
                ? profile.color : this.palette[entry.slot % this.palette.length])
            return {
                id: entry.id, tabs: entry.tabs, color,
                foreground: color ? this.groupForeground(color) : null,
                name: loose ? '' : entry.customName ?? profile?.name ?? (entry.tabs.length === 1 && !sources.get(entry.tabs[0])
                    ? this.i18n.t('Session group') : this.i18n.t('Mixed group')),
                pure: !!profile,
                collapsed: !loose && this.collapsedIds.has(entry.id),
            }
        })
        const rank = (id: string) => {
            const index = this.groupOrderOverride.indexOf(id)
            return index === -1 ? Number.MAX_SAFE_INTEGER : index
        }
        // Reapply persisted group order without gathering separate loose runs.
        const named = groups.filter(g => g.id !== UNGROUPED_ID).sort((a, b) => rank(a.id) - rank(b.id))
        let next = 0
        groups.forEach((group, i) => {
            if (group.id !== UNGROUPED_ID) {
                groups[i] = named[next++]
            }
        })
        const live = new Set(groups.map(g => g.id))
        for (const id of this.collapsedIds) {
            if (!live.has(id)) {
                this.collapsedIds.delete(id)
                this.saveCollapsed()
            }
        }
        if (this.editor) {
            const edited = groups.find(g => g.id === this.editor.id)
            if (edited) {
                this.editor.color = edited.color
            } else {
                this.editor = null
            }
        }

        this.groups = groups
        this.groupOrderOverride = this.groupOrderOverride.filter(id => live.has(id) || !id.startsWith('session-'))
        // 新标签选中事件可能早于分组刷新，归属确定后补做展开。
        if (revealActiveTab) {
            this.expandGroupOf(activeTab)
            this.scheduleActiveTabScroll()
        }
        // Tabby can emit tabsChanged$ outside Angular. The async profile read
        // is already outside the original check. Draw this OnPush view now.
        this.cdr.detectChanges()
        if (this.editingNewGroup) {
            const index = groups.findIndex(g => g.id === this.editingNewGroup)
            this.editingNewGroup = null
            const button = this.host.nativeElement.querySelectorAll<HTMLElement>('.sp-tab-group')[index]?.querySelector<HTMLElement>('.sp-tab-group-header')
            if (button) {
                button.scrollIntoView({ inline: 'nearest', block: 'nearest' })
                this.editGroup(button, groups[index])
            }
        }
    }

    /** 每个标签的进度、活动点和标题变化只订阅一次，避免模板 async 反复重订阅。 */
    private ensureTabState (tab: BaseTabComponent): void {
        if (this.tabStates.has(tab)) {
            return
        }
        const state: TabRuntimeState = {
            progress: null,
            activity: false,
            subscriptions: new Subscription(),
        }
        state.subscriptions.add(tab.progress$.subscribe(progress => {
            state.progress = progress
            this.cdr.markForCheck()
        }))
        state.subscriptions.add(tab.activity$.subscribe(activity => {
            state.activity = activity
            this.cdr.markForCheck()
        }))
        state.subscriptions.add(tab.titleChange$.subscribe(() => this.cdr.markForCheck()))
        this.tabStates.set(tab, state)
    }

    private pruneTabStates (current: Set<BaseTabComponent>): void {
        for (const [tab, state] of this.tabStates) {
            if (current.has(tab)) {
                continue
            }
            state.subscriptions.unsubscribe()
            this.tabStates.delete(tab)
        }
    }

    private loadCollapsed (): void {
        try {
            const stored = JSON.parse(window.localStorage.getItem(COLLAPSED_STORAGE_KEY) ?? '[]')
            if (Array.isArray(stored)) {
                this.collapsedIds = new Set(stored.filter((id): id is string => typeof id === 'string'))
            }
        } catch {
            this.collapsedIds = new Set()
        }
    }

    private loadGroupOrder (): void {
        try {
            const stored = JSON.parse(window.localStorage.getItem(GROUP_ORDER_STORAGE_KEY) ?? '[]')
            if (Array.isArray(stored)) {
                this.groupOrderOverride = stored.filter((id): id is string => typeof id === 'string')
            }
        } catch {
            this.groupOrderOverride = []
        }
    }

    private saveGroupOrder (): void {
        window.localStorage.setItem(GROUP_ORDER_STORAGE_KEY, JSON.stringify(this.groupOrderOverride.filter(id => !id.startsWith('session-'))))
    }

    private moveGroupToIndex (groupId: string, targetIndex: number): void {
        const order = [...this.groups]
        const currentIndex = order.findIndex(g => g.id === groupId)
        if (currentIndex === -1) {
            return
        }
        const [moved] = order.splice(currentIndex, 1)
        const boundedIndex = Math.max(0, Math.min(targetIndex, order.length))
        if (boundedIndex === currentIndex) {
            return
        }
        order.splice(boundedIndex, 0, moved)
        this.groupOrderOverride = order.map(g => g.id).filter(id => id !== UNGROUPED_ID)
        this.saveGroupOrder()
        this.applyTabOrder(order.flatMap(g => g.tabs))
    }

    private moveGroupBy (groupId: string, offset: number): void {
        const currentIndex = this.groups.findIndex(group => group.id === groupId)
        if (currentIndex !== -1) {
            this.moveGroupToIndex(groupId, currentIndex + offset)
        }
    }

    private moveTabWithinGroup (group: GroupedTabsView, tab: BaseTabComponent, targetIndex: number): void {
        const tabs = [...group.tabs]
        const index = tabs.indexOf(tab)
        const boundedIndex = Math.max(0, Math.min(targetIndex, tabs.length - 1))
        if (index === -1 || index === boundedIndex) {
            return
        }
        tabs.splice(index, 1)
        tabs.splice(boundedIndex, 0, tab)

        const order: BaseTabComponent[] = []
        for (const entry of this.groups) {
            order.push(...(entry === group ? tabs : entry.tabs))
        }
        this.applyTabOrder(order)
    }

    /** 鼠标拖动与键盘排序共用同一条提交路径。 */
    private applyTabOrder (order: BaseTabComponent[]): void {
        for (const candidate of this.app.tabs) {
            if (!order.includes(candidate)) {
                order.push(candidate)
            }
        }
        // Respect Tabby's pinned prefix even when a group spans both regions.
        order = order.filter(t => this.app.tabs.includes(t)).sort((a, b) => Number(!!b.effectivelyPinned) - Number(!!a.effectivelyPinned))
        for (let target = 0; target < order.length; target++) {
            if (this.app.tabs[target] !== order[target]) {
                this.app.moveTabToIndex(order[target], target)
            }
        }
        this.scheduleRefresh()
    }

    private scheduleActiveTabScroll (): void {
        if (this.destroyed) {
            return
        }
        if (this.scrollFrame !== null) {
            window.cancelAnimationFrame(this.scrollFrame)
        }
        this.scrollFrame = window.requestAnimationFrame(() => {
            this.scrollFrame = null
            this.scrollActiveTabIntoView()
        })
    }

    private scrollActiveTabIntoView (): void {
        const scrollContainer = this.host.nativeElement.querySelector<HTMLElement>('.sp-tab-groups')
        const activeTab = this.host.nativeElement.querySelector<HTMLElement>('.sp-tab.active')
        if (!activeTab || !scrollContainer) {
            return
        }
        const tabRect = activeTab.getBoundingClientRect()
        const containerRect = scrollContainer.getBoundingClientRect()
        let left = scrollContainer.scrollLeft
        if (tabRect.left < containerRect.left) {
            left -= containerRect.left - tabRect.left
        } else if (tabRect.right > containerRect.right) {
            left += tabRect.right - containerRect.right
        } else {
            return
        }
        scrollContainer.scrollTo({
            left,
            behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
        })
    }

    private navigateTabStrip (event: KeyboardEvent): void {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
            return
        }
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
            return
        }
        const items = Array.from(this.host.nativeElement.querySelectorAll<HTMLElement>('.sp-tab-group-header, .sp-tab'))
        const index = items.indexOf(event.currentTarget as HTMLElement)
        const targetIndex = event.key === 'Home' ? 0
            : event.key === 'End' ? items.length - 1
                : index + (event.key === 'ArrowLeft' ? -1 : 1)
        const target = items[Math.max(0, Math.min(targetIndex, items.length - 1))]
        if (!target) {
            return
        }
        event.preventDefault()
        event.stopPropagation()
        const tabIndex = target.dataset.tabIndex
        if (tabIndex !== undefined) {
            this.app.selectTab(this.app.tabs[Number(tabIndex)])
        }
        target.focus({ preventScroll: true })
        target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }

    private groupForeground (color: string): string {
        const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color)
        if (!match) {
            return '#202124'
        }
        const hex = match[1].length === 3 ? match[1].split('').map(digit => digit + digit).join('') : match[1]
        const value = parseInt(hex, 16)
        const channels = [value >> 16, (value >> 8) & 255, value & 255].map(channel => {
            const level = channel / 255
            return level <= 0.04045 ? level / 12.92 : ((level + 0.055) / 1.055) ** 2.4
        })
        const luminance = channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
        return luminance > 0.179 ? '#202124' : '#fff'
    }

    private saveCollapsed (): void {
        window.localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify([...this.collapsedIds]))
    }
}
