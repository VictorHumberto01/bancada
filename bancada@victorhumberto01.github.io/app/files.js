import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import {_} from './i18n.js';

for (const method of ['enumerate_children_async', 'query_info_async', 'set_display_name_async',
    'make_directory_async', 'trash_async', 'copy_async'])
    Gio._promisify(Gio.File.prototype, method);
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async');
Gio._promisify(Gio.DBusConnection.prototype, 'call');

const ATTRIBUTES = 'standard::*,time::modified,access::can-execute,unix::mode,' +
    'metadata::trusted,metadata::custom-icon,thumbnail::path,id::filesystem';

export const DESKTOP = Gio.File.new_for_path(
    GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DESKTOP) ??
    GLib.build_filenamev([GLib.get_home_dir(), 'Desktop']));

const DOCUMENTS = /^text\/|opendocument|officedocument|msword|ms-excel|ms-powerpoint|rtf|epub/;
const ARCHIVES = /zip|x-tar|compressed|x-7z|x-rar|x-xz|gzip|zstd|cd-image|x-rpm|debian/;

function kindOf(type, isDir, isApp) {
    if (isDir)
        return 'folder';
    if (isApp)
        return 'app';
    if (type === 'application/pdf')
        return 'pdf';
    if (type.startsWith('image/'))
        return 'image';
    if (type.startsWith('video/'))
        return 'video';
    if (type.startsWith('audio/'))
        return 'audio';
    // .odt e .docx são zip por dentro: documentos vêm antes
    if (DOCUMENTS.test(type))
        return 'document';
    return ARCHIVES.test(type) ? 'archive' : 'other';
}

function fromInfo(file, info) {
    const name = info.get_name();
    const type = info.get_content_type() ?? 'application/octet-stream';
    const isDir = info.get_file_type() === Gio.FileType.DIRECTORY;
    let app = null;
    if (!isDir && name.endsWith('.desktop') && file.get_path())
        app = GioUnix.DesktopAppInfo.new_from_filename(file.get_path());
    const custom = info.get_attribute_string('metadata::custom-icon');
    return {
        id: name,
        file,
        name: app?.get_name() ?? info.get_display_name(),
        type,
        isDir,
        app,
        trusted: info.get_attribute_string('metadata::trusted') === 'true' &&
            info.get_attribute_boolean('access::can-execute') &&
            // Se qualquer um pode alterar, não dá para confiar
            !(info.get_attribute_uint32('unix::mode') & 0o002),
        kind: kindOf(type, isDir, !!app),
        modified: info.get_attribute_uint64('time::modified'),
        size: info.get_size(),
        gicon: custom ? new Gio.FileIcon({file: Gio.File.new_for_uri(custom)})
            : app?.get_icon() ?? info.get_icon(),
        thumbnail: info.get_attribute_byte_string('thumbnail::path'),
        isLink: info.get_is_symlink(),
    };
}

export const listDesktop = () => list(DESKTOP);

export async function list(folder) {
    const items = [];
    const children = await folder.enumerate_children_async(ATTRIBUTES,
        Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null);
    for (;;) {
        // eslint-disable-next-line no-await-in-loop
        const infos = await children.next_files_async(100, GLib.PRIORITY_DEFAULT, null);
        if (infos.length === 0)
            break;
        for (const info of infos) {
            if (!info.get_is_hidden() && !info.get_is_backup())
                items.push(fromInfo(folder.get_child(info.get_name()), info));
        }
    }
    children.close_async(GLib.PRIORITY_DEFAULT, null, null);
    return items;
}

export async function listSpecial(settings, monitor) {
    const items = [];
    const special = (id, file, name, gicon, extra = {}) => items.push({
        id, file, name, gicon, special: true, kind: 'special', isDir: true,
        type: 'inode/directory', modified: 0, size: 0, ...extra,
    });
    if (settings.get_boolean('show-home')) {
        special('special:home', Gio.File.new_for_path(GLib.get_home_dir()), _('Home'),
            new Gio.ThemedIcon({name: 'user-home'}));
    }
    if (settings.get_boolean('show-trash')) {
        const file = Gio.File.new_for_uri('trash:///');
        let count = 0;
        try {
            const info = await file.query_info_async('trash::item-count',
                Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null);
            count = info.get_attribute_uint32('trash::item-count');
        } catch {
            // Sem gvfs não há como contar; mostra vazia
        }
        special('special:trash', file, _('Trash'),
            new Gio.ThemedIcon({name: count ? 'user-trash-full' : 'user-trash'}),
            {isTrash: true, count});
    }
    for (const mount of monitor.get_mounts()) {
        const root = mount.get_root();
        const network = !mount.get_volume() || !root.is_native();
        if (mount.is_shadowed() || !settings.get_boolean(network ? 'show-network' : 'show-volumes'))
            continue;
        special(`volume:${mount.get_uuid() ?? root.get_uri()}`, root, mount.get_name(),
            mount.get_icon(), {mount});
    }
    return items;
}

const NO_TIMEOUT = 0x7fffffff;

function nautilus(method, signature, args) {
    return Gio.DBus.session.call('org.gnome.Nautilus',
        '/org/gnome/Nautilus/FileOperations2', 'org.gnome.Nautilus.FileOperations2', method,
        new GLib.Variant(signature, [...args, {}]), null, Gio.DBusCallFlags.NONE, NO_TIMEOUT, null);
}

const uris = files => files.map(f => f.get_uri());

// O Arquivos cuida de progresso, conflitos de nome e desfazer
export const move = (files, target) => nautilus('MoveURIs', '(assa{sv})', [uris(files), target.get_uri()]);
export const copy = (files, target) => nautilus('CopyURIs', '(assa{sv})', [uris(files), target.get_uri()]);
export const emptyTrash = () => nautilus('EmptyTrash', '(ba{sv})', [true]);
export const undo = () => nautilus('Undo', '(a{sv})', []);

export async function trash(files) {
    try {
        await nautilus('TrashURIs', '(asa{sv})', [uris(files)]);
    } catch {
        for (const file of files) {
            // eslint-disable-next-line no-await-in-loop
            await file.trash_async(GLib.PRIORITY_DEFAULT, null);
        }
    }
}

async function filesystem(file) {
    const info = await file.query_info_async('id::filesystem',
        Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null);
    return info.get_attribute_string('id::filesystem');
}

// Como no Arquivos: mesmo disco move, disco diferente copia
export async function transfer(files, target, mayMove) {
    const moving = files.filter(f => !f.get_parent()?.equal(target) && !f.equal(target));
    if (moving.length === 0)
        return;
    let same = false;
    if (mayMove) {
        try {
            const [from, to] = await Promise.all([filesystem(moving[0]), filesystem(target)]);
            same = from !== null && from === to;
        } catch {
            same = false;
        }
    }
    await (same ? move(moving, target) : copy(moving, target));
}

export async function freeChild(name, extension = '') {
    for (let i = 1; ; i++) {
        const child = DESKTOP.get_child(`${name}${i > 1 ? ` ${i}` : ''}${extension}`);
        if (!child.query_exists(null))
            return child;
    }
}

export async function newFolder(name) {
    const child = await freeChild(name);
    await child.make_directory_async(GLib.PRIORITY_DEFAULT, null);
    return child;
}

export async function fromTemplate(template) {
    const [, stem, extension] = /^(.+?)(\.[^.]+)?$/.exec(template.get_basename());
    const child = await freeChild(stem, extension ?? '');
    await template.copy_async(child, Gio.FileCopyFlags.NONE, GLib.PRIORITY_DEFAULT, null, null);
    return child;
}

export function templates() {
    const path = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_TEMPLATES);
    if (!path || path === GLib.get_home_dir())
        return [];
    const found = [];
    try {
        const children = Gio.File.new_for_path(path).enumerate_children(
            'standard::name,standard::type,standard::is-hidden', Gio.FileQueryInfoFlags.NONE, null);
        for (let info = children.next_file(null); info; info = children.next_file(null)) {
            if (info.get_file_type() === Gio.FileType.REGULAR && !info.get_is_hidden())
                found.push(Gio.File.new_for_path(path).get_child(info.get_name()));
        }
    } catch {
        return [];
    }
    return found.sort((a, b) => a.get_basename().localeCompare(b.get_basename())).slice(0, 20);
}

export function rename(file, name) {
    return file.set_display_name_async(name, GLib.PRIORITY_DEFAULT, null);
}

export function trust(item) {
    const info = new Gio.FileInfo();
    info.set_attribute_string('metadata::trusted', 'true');
    item.file.set_attributes_from_info(info, Gio.FileQueryInfoFlags.NONE, null);
    const mode = item.file.query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null)
        .get_attribute_uint32('unix::mode');
    item.file.set_attribute_uint32('unix::mode', (mode | 0o100) & ~0o002, Gio.FileQueryInfoFlags.NONE, null);
}

export function open(item) {
    const context = Gdk.Display.get_default().get_app_launch_context();
    if (item.app)
        item.app.launch([], context);
    else
        Gio.AppInfo.launch_default_for_uri(item.file.get_uri(), context);
}

export function showInFiles(files, method = 'ShowItems') {
    return Gio.DBus.session.call('org.freedesktop.FileManager1', '/org/freedesktop/FileManager1',
        'org.freedesktop.FileManager1', method, new GLib.Variant('(ass)', [uris(files), '']),
        null, Gio.DBusCallFlags.NONE, -1, null);
}

const COPIED = 'x-special/gnome-copied-files';

export function toClipboard(files, cut) {
    const text = [cut ? 'cut' : 'copy', ...uris(files)].join('\n');
    Gdk.Display.get_default().get_clipboard().set_content(Gdk.ContentProvider.new_union([
        Gdk.ContentProvider.new_for_bytes(COPIED, new GLib.Bytes(new TextEncoder().encode(text))),
        Gdk.ContentProvider.new_for_value(Gdk.FileList.new_from_array(files)),
    ]));
}

export function clipboardHasFiles() {
    const formats = Gdk.Display.get_default().get_clipboard().get_formats();
    return formats.contain_mime_type(COPIED) || formats.contain_mime_type('text/uri-list') ||
        formats.contain_gtype(Gdk.FileList.$gtype);
}

export async function paste() {
    const clipboard = Gdk.Display.get_default().get_clipboard();
    let files = [];
    let cut = false;
    if (clipboard.get_formats().contain_mime_type(COPIED)) {
        const text = await new Promise((resolve, reject) => {
            clipboard.read_async([COPIED], GLib.PRIORITY_DEFAULT, null, (c, res) => {
                try {
                    const [stream] = c.read_finish(res);
                    const output = Gio.MemoryOutputStream.new_resizable();
                    output.splice_async(stream, Gio.OutputStreamSpliceFlags.CLOSE_SOURCE |
                        Gio.OutputStreamSpliceFlags.CLOSE_TARGET, GLib.PRIORITY_DEFAULT, null,
                    (o, result) => {
                        try {
                            o.splice_finish(result);
                            resolve(new TextDecoder().decode(o.steal_as_bytes().toArray()));
                        } catch (e) {
                            reject(e);
                        }
                    });
                } catch (e) {
                    reject(e);
                }
            });
        });
        const [verb, ...list] = text.split('\n').map(l => l.trim()).filter(Boolean);
        cut = verb === 'cut';
        files = list.map(uri => Gio.File.new_for_uri(uri));
    } else {
        files = await new Promise((resolve, reject) => {
            clipboard.read_value_async(Gdk.FileList.$gtype, GLib.PRIORITY_DEFAULT, null, (c, res) => {
                try {
                    resolve(c.read_value_finish(res).get_files());
                } catch (e) {
                    reject(e);
                }
            });
        });
    }
    if (files.length === 0)
        return;
    await (cut ? move(files, DESKTOP) : copy(files, DESKTOP));
    if (cut)
        clipboard.set_content(null);
}
