/**
 * One Angular-owned button. When the sidebar is hidden it must live outside
 * the hidden element. Never reparent or restyle Tabby's own toolbar buttons.
 */
export class SidebarTogglePosition {
    private readonly header = this.button.parentElement!
    private readonly container = this.header.closest<HTMLElement>('.window.d-flex')!
    private readonly observer = new MutationObserver(() => this.place())

    constructor (private button: HTMLButtonElement) { }

    sync (hidden: boolean): void {
        this.observer.disconnect()
        if (!hidden) {
            this.header.prepend(this.button)
            return
        }
        this.place()
    }

    destroy (): void {
        this.observer.disconnect()
        this.button.remove()
    }

    private place (): void {
        // Fullscreen can replace the whole tab bar. Observe just the hosts,
        // never terminal output or the children of individual tabs.
        this.observer.disconnect()
        this.observer.observe(this.container, { childList: true })
        const main = this.container.querySelector<HTMLElement>(':scope > .content.main')
        const bar = main?.querySelector<HTMLElement>(':scope > .tab-bar')
        const standalone = main?.querySelector<HTMLElement>(':scope > sidebar-plus-grouped-tabs')
        if (main) {
            this.observer.observe(main, { childList: true, attributes: true, attributeFilter: ['class'] })
        }
        // Keep a left edge even with right-hand vertical tabs, or no tab bar.
        const target = main?.classList.contains('tabs-on-right') ? this.container : bar ?? standalone ?? this.container
        const anchor = target === bar ? bar.querySelector(':scope > .tabs') : target.firstElementChild
        if (this.button.parentElement !== target || (anchor !== this.button && this.button.nextElementSibling !== anchor)) {
            target.insertBefore(this.button, anchor)
        }
        if (bar) {
            this.observer.observe(bar, { childList: true })
        }
    }
}
