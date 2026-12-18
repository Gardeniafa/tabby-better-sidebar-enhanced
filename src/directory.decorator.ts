import { Injectable } from '@angular/core'
import { Subscription } from 'rxjs'
import { ConfigService } from 'tabby-core'
import { BaseSession, BaseTerminalTabComponent, TerminalDecorator } from 'tabby-terminal'
import { isSSHTab } from './tabs'
import { Osc7Reader, remoteDirectory } from './terminalDirectory'

// Multiplexed SSH tabs share a transport, but each shell has its own cwd.
const directories = new WeakMap<BaseSession, string>()

export function directoryOf (session?: BaseSession|null): string|null {
    return session ? directories.get(session) ?? null : null
}

@Injectable()
export class DirectoryDecorator extends TerminalDecorator {
    constructor (private config: ConfigService) {
        super()
    }

    override attach (tab: BaseTerminalTabComponent<any>): void {
        if (!isSSHTab(tab)) {
            return
        }
        // Tabby 1.0.238 only caches OSC 1337. After an OSC 7 prompt its
        // snapshot may refer to an older directory, even on the same shell.
        const preferPrompt = new WeakSet<BaseSession>()
        let watched: BaseSession|null = null
        let events = new Subscription()
        const sync = () => {
            const sp = this.config.store.sidebarPlus
            const session = sp.enabled && sp.showSftp && sp.sftpFollowTerminal ? tab.session : null
            if (session === watched) {
                return
            }
            events.unsubscribe()
            if (watched) {
                directories.delete(watched)
            }
            watched = session
            if (!session) {
                return
            }
            const reader = new Osc7Reader()
            const report = (value: string|null) => {
                const path = remoteDirectory(value)
                if (path && watched === session) {
                    directories.set(session, path)
                }
            }
            events = new Subscription()
            events.add(session.oscProcessor?.cwdReported$?.subscribe(path => {
                preferPrompt.delete(session)
                report(path)
            }))
            const receiveOsc7 = (path: string) => {
                preferPrompt.add(session)
                report(path)
            }
            events.add(session.output$.subscribe(chunk => reader.feed(chunk, receiveOsc7)))
            // Never let an initial snapshot overwrite a more recent prompt.
            if (!preferPrompt.has(session)) {
                const current = events
                void session.getWorkingDirectory().then(path => {
                    if (!current.closed && !directories.has(session)) {
                        report(path)
                    }
                }).catch(() => { /* wait for a prompt */ })
            }
        }
        this.subscribeUntilDetached(tab, tab.sessionChanged$.subscribe(sync))
        this.subscribeUntilDetached(tab, this.config.changed$.subscribe(sync))
        this.subscribeUntilDetached(tab, new Subscription(() => {
            events.unsubscribe()
            if (watched) {
                directories.delete(watched)
                watched = null
            }
        }))
        sync()
    }
}
