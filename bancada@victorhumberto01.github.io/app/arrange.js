import GLib from 'gi://GLib';
import {_} from './i18n.js';

const KINDS = () => ({
    image: _('Images'),
    pdf: _('PDFs'),
    document: _('Documents'),
    video: _('Videos'),
    audio: _('Music'),
    archive: _('Archives'),
    app: _('Applications'),
    other: _('Other'),
    folder: _('Folders'),
});
const ORDER = ['app', 'image', 'pdf', 'document', 'video', 'audio', 'archive', 'other', 'folder'];

const byName = (a, b) => a.name.localeCompare(b.name, undefined, {numeric: true});

export function sort(items, mode) {
    const compare = {
        name: byName,
        modified: (a, b) => b.modified - a.modified || byName(a, b),
        kind: (a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || byName(a, b),
        size: (a, b) => b.size - a.size || byName(a, b),
    }[mode];
    return [...items].sort(compare);
}

function periods() {
    const now = GLib.DateTime.new_now_local();
    const today = GLib.DateTime.new_local(
        now.get_year(), now.get_month(), now.get_day_of_month(), 0, 0, 0);
    return [
        ['today', _('Today'), today.to_unix()],
        ['yesterday', _('Yesterday'), today.add_days(-1).to_unix()],
        ['week', _('Last 7 Days'), today.add_days(-7).to_unix()],
        ['month', _('Last 30 Days'), today.add_days(-30).to_unix()],
        ['earlier', _('Earlier'), 0],
    ];
}

// Agrupa como o macOS: pastas ficam soltas e um arquivo sozinho não vira pilha.
export function stack(items, mode, sortBy) {
    const loose = items.filter(i => i.kind === 'folder');
    const files = sort(items.filter(i => i.kind !== 'folder'), sortBy);
    const groups = mode === 'kind'
        ? ORDER.map(k => [k, KINDS()[k], files.filter(f => f.kind === k)])
        : periods().map(([id, name, since], i, all) => [id, name, files.filter(f =>
            f.modified >= since && (i === 0 || f.modified < all[i - 1][2]))]);
    const result = [];
    for (const [id, name, children] of groups) {
        if (children.length === 1)
            result.push(children[0]);
        else if (children.length > 1)
            result.push({id: `stack:${id}`, name, children, isStack: true, kind: 'stack'});
    }
    return [...result, ...sort(loose, sortBy)];
}
