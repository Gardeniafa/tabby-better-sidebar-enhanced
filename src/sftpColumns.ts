export interface Ownership {
    uid?: number
    gid?: number
    user?: string
    owner?: string
    group?: string
}

// Tabby 1.0.238 projects russh entries to SFTPFile and discards uid/gid.
// Decorate just this browser's session, keeping the host's conversion and
// a single readdir per listing. No prototype changes or remote commands.
export function withOwnership<T extends object> (session: T): T {
    type Entry = { metadata?: Ownership }
    const host = session as { _makeFile?: (path: string, entry: Entry) => Ownership }
    if (typeof host._makeFile !== 'function') {
        return session
    }
    return Object.create(session, {
        _makeFile: {
            value: (path: string, entry: Entry) => {
                const file = host._makeFile(path, entry)
                const metadata = entry?.metadata
                if (metadata) {
                    file.uid ??= metadata.uid
                    file.gid ??= metadata.gid
                    file.owner ??= metadata.owner ?? metadata.user
                    file.group ??= metadata.group
                }
                return file
            },
        },
    })
}

export function ownerLabel (item: Ownership, field: 'owner'|'group'): string {
    const value = field === 'owner' ? item.owner || item.user || item.uid : item.group || item.gid
    return value == null || value === '' ? '—' : String(value)
}

export function columnWidth (id: string, width: number): number {
    return Math.max(id === 'name' ? 56 : 38, Math.min(900, Math.round(width)))
}
