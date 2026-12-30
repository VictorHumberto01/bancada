import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import {_, format} from './i18n.js';
import * as Files from './files.js';

// Mesma biblioteca do Arquivos; sem ela, os itens somem do menu
let Autoar = null;
try {
    // Um await aqui prenderia as promessas do programa todo
    imports.gi.versions.GnomeAutoar = '0.1';
    Autoar = imports.gi.GnomeAutoar;
} catch {
    console.warn('gnome-autoar is missing: no archive support');
}

const FORMATS = Autoar ? [
    ['.zip', Autoar.Format.ZIP, Autoar.Filter.NONE],
    ['.tar.xz', Autoar.Format.TAR, Autoar.Filter.XZ],
    ['.7z', Autoar.Format['7ZIP'], Autoar.Filter.NONE],
] : [];

export const canCompress = () => Autoar !== null;
export const canExtract = item => Autoar !== null && !item.isDir && !item.app &&
    Autoar.check_mime_type_supported(item.type);

// Aviso fixo com Cancelar enquanto o trabalho dura
async function work(desktop, title, tool) {
    const cancellable = new Gio.Cancellable();
    const toast = new Adw.Toast({title, use_markup: false, timeout: 0, button_label: _('Cancel')});
    toast.connect('button-clicked', () => cancellable.cancel());
    desktop.toast(toast);
    try {
        await new Promise((resolve, reject) => {
            tool.connect('completed', () => resolve());
            tool.connect('cancelled', () => reject(
                new GLib.Error(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED, '')));
            tool.connect('error', (_t, error) => reject(error));
            tool.start_async(cancellable);
        });
    } finally {
        toast.dismiss();
    }
}

const cancelled = e => e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED);

export function compress(desktop, files) {
    const single = files.length === 1;
    const base = single ? files[0].get_basename().replace(/(.)\.[^.]+$/, '$1') : _('Archive');
    const name = new Adw.EntryRow({title: _('Name'), text: base, activates_default: true});
    const kind = new Adw.ComboRow({
        title: _('Format'), model: Gtk.StringList.new(FORMATS.map(([extension]) => extension)),
    });
    const password = new Adw.PasswordEntryRow({
        title: _('Password (optional)'), activates_default: true,
    });
    const list = new Gtk.ListBox({
        css_classes: ['boxed-list'], selection_mode: Gtk.SelectionMode.NONE,
    });
    [name, kind, password].forEach(row => list.append(row));
    const dialog = new Adw.AlertDialog({
        heading: _('Compress'), extra_child: list, focus_widget: name,
    });
    dialog.add_response('cancel', _('Cancel'));
    dialog.add_response('create', _('Create'));
    dialog.set_response_appearance('create', Adw.ResponseAppearance.SUGGESTED);
    dialog.default_response = 'create';
    dialog.close_response = 'cancel';

    const output = () => Files.DESKTOP.get_child(name.text.trim() + FORMATS[kind.selected][0]);
    const check = () => {
        const text = name.text.trim();
        const valid = !!text && !text.includes('/');
        const taken = valid && output().query_exists(null);
        dialog.body = taken ? _('Another item already has this name') : '';
        dialog.set_response_enabled('create', valid && !taken);
        password.visible = kind.selected === 0;
    };
    name.connect('changed', check);
    kind.connect('notify::selected', check);
    check();
    dialog.connect('response', (_d, response) => {
        if (response !== 'create')
            return;
        const [, archive, filter] = FORMATS[kind.selected];
        const secret = kind.selected === 0 ? password.text : '';
        desktop.run(create(desktop, files, output(), archive, filter, secret));
    });
    dialog.present(desktop.current.window);
}

async function create(desktop, files, output, archive, filter, password) {
    // Trabalha em um nome oculto: nunca grava por cima de outro arquivo
    const partial = Files.DESKTOP.get_child(`.bancada-${GLib.uuid_string_random()}`);
    const tool = Autoar.Compressor.new(files, partial, archive, filter, false);
    tool.set_output_is_dest(true);
    if (password)
        tool.set_passphrase(password);
    try {
        await work(desktop, format(_('Compressing “%s”…'), output.get_basename()), tool);
        partial.move(output, Gio.FileCopyFlags.NONE, null, null);
        desktop.toast(format(_('“%s” created'), output.get_basename()));
    } catch (e) {
        removeTree(partial);
        if (!cancelled(e))
            throw e;
    }
}

export async function extract(desktop, item, password = null) {
    // Extrai em uma pasta oculta e só mostra o resultado completo
    const folder = Files.DESKTOP.get_child(`.bancada-${GLib.uuid_string_random()}`);
    folder.make_directory(null);
    const tool = Autoar.Extractor.new(item.file, folder);
    tool.set_output_is_dest(true);
    if (password !== null)
        tool.set_passphrase(password);
    try {
        await work(desktop, format(_('Extracting “%s”…'), item.name), tool);
        const names = children(folder);
        // Um item só dispensa a pasta em volta
        const [source, name] = names.length === 1
            ? [folder.get_child(names[0]), names[0]]
            : [folder, item.id.replace(/(.)(\.tar)?\.[^.]+$/, '$1')];
        const [, stem, extension] = source === folder
            ? [null, name, ''] : /^(.+?)(\.[^.]+)?$/.exec(name);
        const target = await Files.freeChild(stem, extension ?? '');
        source.move(target, Gio.FileCopyFlags.NOFOLLOW_SYMLINKS, null, null);
        if (source !== folder)
            removeTree(folder);
        desktop.toast(format(_('“%s” extracted'), item.name));
    } catch (e) {
        removeTree(folder);
        if (e.matches?.(Autoar.Extractor.quark(), Autoar.PASSPHRASE_REQUIRED_ERRNO))
            askPassword(desktop, item);
        else if (!cancelled(e))
            throw e;
    }
}

function askPassword(desktop, item) {
    const row = new Adw.PasswordEntryRow({title: _('Password'), activates_default: true});
    const list = new Gtk.ListBox({
        css_classes: ['boxed-list'], selection_mode: Gtk.SelectionMode.NONE,
    });
    list.append(row);
    const dialog = new Adw.AlertDialog({
        heading: _('Password Required'),
        body: format(_('“%s” is protected by a password.'), item.name),
        extra_child: list,
    });
    dialog.add_response('cancel', _('Cancel'));
    dialog.add_response('extract', _('Extract'));
    dialog.set_response_appearance('extract', Adw.ResponseAppearance.SUGGESTED);
    dialog.default_response = 'extract';
    dialog.close_response = 'cancel';
    dialog.connect('response', (_d, response) => {
        if (response === 'extract')
            desktop.run(extract(desktop, item, row.text));
    });
    dialog.present(desktop.current.window);
    row.grab_focus();
}

function children(folder) {
    const found = [];
    const list = folder.enumerate_children('standard::name',
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null);
    for (let info = list.next_file(null); info; info = list.next_file(null))
        found.push(info.get_name());
    list.close(null);
    return found;
}

// Só para as pastas ocultas criadas aqui; não segue links simbólicos
function removeTree(file) {
    try {
        if (file.query_file_type(Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null) === Gio.FileType.DIRECTORY)
            children(file).forEach(name => removeTree(file.get_child(name)));
        file.delete(null);
    } catch (e) {
        if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            console.warn(e.message);
    }
}
