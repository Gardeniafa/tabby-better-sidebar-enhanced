// Session group IDs are intentionally distinct from Tabby profile group IDs.
// Membership and manual edits last exactly as long as the group has members.
export const UNGROUPED_ID = 'ungrouped'
export const DEFAULT_PALETTE = [
    '#8ab4f8', '#81c995', '#fdd663', '#f28b82', '#c58af9',
    '#78d9ec', '#ffad70', '#f6a4d6', '#bdc1c6',
]

// The centre of a loose tab makes a group. Both edges remain insertion targets.
export function tabDropAction (fraction: number, canStack: boolean): 'stack'|'before'|'after' {
    if (canStack && fraction >= .22 && fraction <= .78) {
        return 'stack'
    }
    return fraction < .5 ? 'before' : 'after'
}

// The dragged tab can cross the boundary before the pointer does. Leave a
// usable exit on the outermost tab even when another group is right next to it.
export function groupExitSide (
    x: number, dx: number, strip: { left: number, right: number }, first: boolean, last: boolean,
): 'left'|'right'|null {
    const threshold = 28
    const outside = 12
    const right = last ? strip.right - threshold : strip.right + outside
    const left = first ? strip.left + threshold : strip.left - outside
    if (dx >= threshold && x >= right) {
        return 'right'
    }
    if (dx <= -threshold && x <= left) {
        return 'left'
    }
    return null
}

export function validColor (value: unknown): value is string {
    return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
}

export function groupPalette (values: unknown): string[] {
    return DEFAULT_PALETTE.map((fallback, i) => Array.isArray(values) && validColor(values[i]) ? values[i] : fallback)
}

// null means that at least one pane is ungrouped or belongs to a different
// profile group. undefined means a split is still waiting for its first pane.
export function commonSource (ids: (string|null)[]): string|null|undefined {
    if (!ids.length) {
        return undefined
    }
    return ids[0] && ids.every(id => id === ids[0]) ? ids[0] : null
}

interface SessionGroup {
    origin: string|null
    name?: string
    color?: string
    slot: number
}

export interface SessionGroupView<T> {
    id: string
    tabs: T[]
    pureId: string|null
    customName?: string
    color?: string
    slot: number
}

export class SessionGroups<T extends object> {
    private membership = new WeakMap<T, string>()
    private metadata = new Map<string, SessionGroup>()
    private serial = 0
    private nextColor = 0

    idOf (tab: T): string|undefined {
        return this.membership.get(tab)
    }

    create (tab: T, source: string|null = null): string {
        const preferred = source && 'profile-' + source
        const id = preferred && !this.metadata.has(preferred) ? preferred : 'session-' + ++this.serial
        this.metadata.set(id, { origin: source, slot: this.nextColor++ })
        this.membership.set(tab, id)
        return id
    }

    move (tab: T, id: string): void {
        if (id === UNGROUPED_ID || this.metadata.has(id)) {
            this.membership.set(tab, id)
        }
    }

    rename (id: string, name: string): void {
        const meta = this.metadata.get(id)
        if (meta && name.trim()) {
            meta.name = name.trim()
        }
    }

    recolor (id: string, color?: string): void {
        const meta = this.metadata.get(id)
        if (meta) {
            meta.color = validColor(color) ? color : undefined
        }
    }

    // Re-evaluate purity on every refresh, but auto-assign only newly opened
    // tabs. Leaving a group is an explicit assignment as well.
    sync (sources: Map<T, string|null|undefined>, auto: boolean): SessionGroupView<T>[] {
        const buckets = new Map<string, T[]>()
        const add = (id: string, tab: T) => {
            const bucket = buckets.get(id) ?? []
            bucket.push(tab)
            buckets.set(id, bucket)
        }
        for (const tab of sources.keys()) {
            const id = this.idOf(tab)
            if (id && this.metadata.has(id)) {
                add(id, tab)
            }
        }
        const targets = new Map<string, string>()
        for (const [id, meta] of this.metadata) {
            const members = buckets.get(id)
            if (!members) {
                this.metadata.delete(id)
                continue
            }
            if (meta.name) {
                continue // manual rename permanently opts this live group out
            }
            const source = commonSource(members.map(t => sources.get(t) ?? null))
            if (source) {
                meta.origin = source
                targets.set(source, id)
            } else if (meta.origin && members.some(t => sources.get(t) === meta.origin) && !targets.has(meta.origin)) {
                targets.set(meta.origin, id)
            }
        }
        buckets.clear()
        // Loose tabs can appear on either side of a group. Keep each run
        // beside its neighbours instead of collecting them at one end.
        const runs: { id: string, tabs: T[] }[] = []
        for (const [tab, source] of sources) {
            let id = this.idOf(tab)
            if (id && id !== UNGROUPED_ID && !this.metadata.has(id)) {
                id = undefined
            }
            if (!id && source !== undefined) {
                if (auto && source) {
                    id = targets.get(source) ?? this.create(tab, source)
                    targets.set(source, id)
                } else {
                    id = UNGROUPED_ID
                }
                this.membership.set(tab, id)
            }
            id ??= UNGROUPED_ID
            const previous = runs[runs.length - 1]
            if (id === UNGROUPED_ID && previous?.id !== id) {
                buckets.delete(id)
            }
            if (!buckets.has(id)) {
                const tabs: T[] = []
                buckets.set(id, tabs)
                runs.push({ id, tabs })
            }
            buckets.get(id)!.push(tab)
        }
        return runs.map(({ id, tabs }) => {
            const meta = this.metadata.get(id)
            const pureId = meta && !meta.name ? commonSource(tabs.map(t => sources.get(t) ?? null)) : null
            return {
                id, tabs, pureId, customName: meta?.name,
                color: meta?.color, slot: meta?.slot ?? 0,
            }
        })
    }
}
