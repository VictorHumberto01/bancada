// Prévia rápida do Arquivos (GNOME Sushi) com a barra de espaço
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {_} from './i18n.js';
import * as Files from './files.js';
import * as Menus from './menus.js';

const NAME = 'org.gnome.NautilusPreviewer';
const PATH = '/org/gnome/NautilusPreviewer';
const IFACE = 'org.gnome.NautilusPreviewer2';
// Gtk.DirectionType
const ARROWS = {2: [0, -1], 3: [0, 1], 4: [-1, 0], 5: [1, 0]};

const call = (iface, method, args) => Gio.DBus.session.call(NAME, PATH, iface, method, args,
    null, Gio.DBusCallFlags.NONE, 10000, null);

export class Preview {
    constructor(desktop) {
        this._desktop = desktop;
        this._ours = false;
        // O Arquivos usa a mesma prévia; a dele sempre diz qual é a janela
        Gio.DBus.session.signal_subscribe(NAME, 'org.freedesktop.DBus.Properties', 'PropertiesChanged', PATH,
            null, Gio.DBusSignalFlags.NONE, (_c, _s, _p, _i, _n, args) => {
                const [, {ParentHandle}] = args.recursiveUnpack();
                if (ParentHandle)
                    this._ours = false;
            });
        Gio.DBus.session.signal_subscribe(NAME, IFACE, null, PATH, null, Gio.DBusSignalFlags.NONE,
            (_c, _s, _p, _i, signal, args) => {
                if (this._ours)
                    this._signal(signal, args.deepUnpack()[0]).catch(e => console.debug(e.message));
            });
    }

    toggle(item) {
        if (item?.file && !item.isStack && !item.isMore)
            this._show(item.file, true).catch(() => this._desktop.toast(
                _('Previews need the “sushi” package')));
    }

    async _show(file, close) {
        this._ours = true;
        const uri = file.get_uri();
        // Sem o token, o GNOME abriria a prévia atrás das outras janelas
        const token = Gdk.Display.get_default().get_app_launch_context()
            .get_startup_notify_id(null, [file]) ?? '';
        try {
            await call(IFACE, 'ShowFile', new GLib.Variant('(ssbs)', [uri, '', close, token]));
        } catch (e) {
            // Versões mais antigas não recebem o token
            if (!e.matches?.(Gio.DBusError, Gio.DBusError.INVALID_ARGS))
                throw e;
            await call(IFACE, 'ShowFile', new GLib.Variant('(ssb)', [uri, '', close]));
        }
    }

    async _signal(signal, value) {
        if (signal === 'SelectionEvent') {
            if (!ARROWS[value])
                return;
            const item = this._desktop.moveSelection(...ARROWS[value]);
            if (item?.file && !item.isStack)
                await this._show(item.file, false);
            return;
        }
        const item = this._desktop.selected.find(i => i.file?.get_uri() === value);
        if (!item)
            return;
        if (signal === 'NavigateTo')
            await Files.showInFiles([item.file]);
        else if (signal === 'Rename' && !item.special)
            Menus.rename(this._desktop, this._desktop.viewOf(item.id));
        else if (signal === 'Trash' && !item.special)
            await Files.trash([item.file]);
    }
}
