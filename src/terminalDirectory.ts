/** Only absolute, remote POSIX paths can be passed to the SFTP panel. */
export function remoteDirectory (path?: string|null): string|null {
    if (!path || !path.startsWith('/') || path.length > 8192 || /[\x00-\x1f\x7f-\x9f]/.test(path)) {
        return null
    }
    return path.replace(/\/+$/, '') || '/'
}

/**
 * Tabby consumes OSC 1337 but passes OSC 7 through to xterm. Handle split
 * writes, BEL/ST, and URI-encoded UTF-8 without recording the output stream.
 * A URI's host never selects the SFTP connection.
 */
export class Osc7Reader {
    private partial = ''

    feed (chunk: string, report: (path: string) => void): void {
        if (!this.partial && !chunk.includes('\x1b')) {
            return
        }
        const text = this.partial + chunk
        this.partial = ''
        const prefix = '\x1b]7;file://'
        let offset = 0
        while (offset < text.length) {
            const start = text.indexOf(prefix, offset)
            if (start < 0) {
                const tail = text.slice(-prefix.length)
                const last = tail.lastIndexOf('\x1b')
                if (last >= 0 && prefix.startsWith(tail.slice(last))) {
                    this.partial = tail.slice(last)
                }
                break
            }
            let end = start + prefix.length
            while (end < text.length && end - start <= 24576 && !/[\x07\x1b\x18\x1a\x9c]/.test(text[end])) {
                end++
            }
            if (end - start > 24576) {
                offset = end
                continue
            }
            if (end === text.length || (text[end] === '\x1b' && end + 1 === text.length)) {
                this.partial = text.slice(start)
                break
            }
            offset = end
            if (text[end] !== '\x07' && text[end] !== '\x9c' && !text.startsWith('\x1b\\', end)) {
                continue
            }
            const uri = text.slice(start + prefix.length, end)
            const slash = uri.indexOf('/')
            if (slash >= 0) {
                try {
                    const path = remoteDirectory(decodeURIComponent(uri.slice(slash)))
                    if (path) {
                        report(path)
                    }
                } catch {
                    // Invalid percent encoding is not a directory report.
                }
            }
        }
    }
}

interface DirectoryPanel {
    path: string
    editingPath: string|null
    fileList: unknown[]|null
    navigate (path: string, fallbackOnError: boolean): Promise<void>
}

/** Consume each change once. Manual browsing lasts until the next actual cd. */
export class DirectoryFollower {
    private last: string|null = null

    reset (): void {
        this.last = null
    }

    update (panel: DirectoryPanel, directory: string|null): void {
        if (!directory || directory === this.last || panel.fileList == null || panel.editingPath !== null) {
            return
        }
        this.last = directory
        if (directory !== panel.path) {
            void panel.navigate(directory, true).catch(error => console.warn('[tabby-weave] SFTP navigation failed', error))
        }
    }
}
