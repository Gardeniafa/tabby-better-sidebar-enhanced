// Numbers belong to live top-level tabs. Recycle gaps without renumbering
// surviving tabs, including when Tabby moves a pinned tab to the front.
export class TabIndices<T> {
    private readonly numbers = new Map<T, number>()

    sync (tabs: T[]): void {
        const live = new Set(tabs)
        const used = new Set<number>()
        for (const [tab, number] of this.numbers) {
            if (live.has(tab)) {
                used.add(number)
            } else {
                this.numbers.delete(tab)
            }
        }
        let next = 1
        for (const tab of tabs) {
            if (!this.numbers.has(tab)) {
                while (used.has(next)) {
                    next++
                }
                this.numbers.set(tab, next++)
            }
        }
    }

    numberOf (tab: T): number|undefined {
        return this.numbers.get(tab)
    }

    // AppRoot handles tab-N by array position. A vacant number must never
    // select a different live terminal at the old position.
    hotkey (id: string, tabs: T[]): string {
        const match = /^tab-(\d+)$/.exec(id)
        if (!match) {
            return id
        }
        const index = tabs.findIndex(tab => this.numberOf(tab) === Number(match[1]))
        return index === -1 ? 'sidebar-plus-vacant-index' : 'tab-' + (index + 1)
    }
}
