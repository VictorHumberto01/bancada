import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import {_} from '../i18n.js';
import * as Files from '../files.js';
import {load} from '../thumbnails.js';
import {Widget, clear, heading, iconButton, label, placeholder} from './base.js';
import {pickFolder} from './dialogs.js';

const open = (desktop, item) => {
    try {
        Files.open(item);
    } catch (e) {
        desktop.toast(e.message);
    }
};

const dragFile = (widget, file) => {
    const source = new Gtk.DragSource({actions: Gdk.DragAction.COPY | Gdk.DragAction.MOVE});
    source.connect('prepare', () =>
        Gdk.ContentProvider.new_for_value(Gdk.FileList.new_from_array([file])));
    widget.add_controller(source);
};

export const Folder = GObject.registerClass(
class BancadaFolder extends Widget {
    _init(config, desktop) {
        super._init(config, desktop);
        this._head = heading('', iconButton('folder-open-symbolic', _('Open in Files'), () =>
            open(desktop, {file: this.folder})));
        this._grid = new Gtk.FlowBox({
            selection_mode: Gtk.SelectionMode.NONE, homogeneous: true, max_children_per_line: 20,
            valign: Gtk.Align.START, column_spacing: 2, row_spacing: 2,
        });
        this._scroll = new Gtk.ScrolledWindow({
            child: this._grid, vexpand: true, hscrollbar_policy: Gtk.PolicyType.NEVER,
        });
        this._empty = placeholder('folder-symbolic', _('Empty folder. Drop files here'));
        [this._head, this._scroll, this._empty].forEach(w => this.body.append(w));
        this._watch();
    }

    get folder() {
        return this._file;
    }

    _watch() {
        this._monitor?.cancel();
        this._file = Gio.File.new_for_path(this.config.path ??
            GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD) ?? GLib.get_home_dir());
        this._head.title.label = this._file.get_basename();
        this._dirty = true;
        try {
            this._monitor = this._file.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
            this._monitor.connect('changed', () => {
                this._dirty = true;
                if (this.active && !this._wait) {
                    this._wait = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
                        this._wait = 0;
                        this.refresh();
                        return GLib.SOURCE_REMOVE;
                    });
                }
            });
        } catch (e) {
            console.debug(e.message);
        }
    }

    refresh() {
        if (!this._dirty)
            return;
        this._dirty = false;
        Files.list(this._file).then(items => this._fill(items)).catch(e => {
            console.debug(e.message);
            this._fill([]);
        });
    }

    _fill(items) {
        this._grid.remove_all();
        this._scroll.visible = items.length > 0;
        this._empty.visible = items.length === 0;
        items.sort((a, b) => b.modified - a.modified);
        for (const item of items.slice(0, 60)) {
            const name = label(item.name, 'caption');
            name.max_width_chars = 9;
            const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 2});
            const image = new Gtk.Image({gicon: item.gicon, pixel_size: 40});
            load(item, texture => image.set_from_paintable(texture));
            box.append(image);
            box.append(name);
            const button = new Gtk.Button({child: box, css_classes: ['flat', 'tile'], tooltip_text: item.name});
            // Atalhos daqui abrem como arquivo comum: só a área de trabalho pergunta se confia
            button.connect('clicked', () => open(this.desktop, item.app ? {file: this._file} : item));
            dragFile(button, item.file);
            this._grid.append(button);
        }
    }

    edit() {
        pickFolder(this.desktop, this._file.get_path(), path => {
            this.config.path = path;
            this.save();
            this._watch();
            this.refresh();
        });
    }

    stop() {
        super.stop();
        this._monitor?.cancel();
        if (this._wait)
            GLib.source_remove(this._wait);
        this._wait = 0;
    }
});

export const Recent = GObject.registerClass(
class BancadaRecent extends Widget {
    _init(config, desktop) {
        super._init(config, desktop);
        this._list = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 2, vexpand: true});
        this.body.append(heading(_('Recent')));
        this.body.append(this._list);
        this._manager = Gtk.RecentManager.get_default();
        this._signal = this._manager.connect('changed', () => {
            this._dirty = true;
            if (this.active)
                this.refresh();
        });
        this._dirty = true;
    }

    arrange() {
        this._dirty = true;
        if (this.active)
            this.refresh();
    }

    refresh() {
        if (!this._dirty)
            return;
        this._dirty = false;
        clear(this._list);
        const room = Math.max(1, Math.floor((this.h - 26) / 36));
        const items = this._manager.get_items().filter(i => i.is_local())
            .map(i => ({i, time: Math.max(i.get_visited().to_unix(), i.get_modified().to_unix())}))
            .sort((a, b) => b.time - a.time);
        let count = 0;
        for (const {i} of items) {
            if (count === room)
                break;
            if (!i.exists())
                continue;
            count++;
            const file = Gio.File.new_for_uri(i.get_uri());
            const name = label(i.get_display_name());
            name.xalign = 0;
            name.hexpand = true;
            const box = new Gtk.Box({spacing: 8});
            box.append(new Gtk.Image({gicon: i.get_gicon(), pixel_size: 24}));
            box.append(name);
            const button = new Gtk.Button({child: box, css_classes: ['flat', 'tile'], tooltip_text: file.get_path()});
            button.connect('clicked', () => open(this.desktop, {file}));
            dragFile(button, file);
            this._list.append(button);
        }
        if (!count)
            this._list.append(placeholder('document-open-recent-symbolic', _('No recent files')));
    }

    stop() {
        super.stop();
        if (this._signal)
            this._manager.disconnect(this._signal);
        this._signal = 0;
    }
});

export const Apps = GObject.registerClass(
class BancadaApps extends Widget {
    _init(config, desktop) {
        super._init(config, desktop);
        this._shell = new Gio.Settings({schema_id: 'org.gnome.shell'});
        this._grid = new Gtk.Grid({
            column_homogeneous: true, row_homogeneous: true, vexpand: true, hexpand: true,
        });
        this.body.append(this._grid);
        this._signal = this._shell.connect('changed::favorite-apps', () => this.arrange());
    }

    arrange() {
        clear(this._grid);
        const columns = Math.max(1, Math.floor(this.w / 72));
        const rows = Math.max(1, Math.floor(this.h / 76));
        this._shell.get_strv('favorite-apps').map(id => GioUnix.DesktopAppInfo.new(id)).filter(Boolean)
            .slice(0, columns * rows).forEach((app, i) => {
                const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 2, valign: Gtk.Align.CENTER});
                box.append(new Gtk.Image({gicon: app.get_icon(), pixel_size: 44}));
                const name = label(app.get_name(), 'caption');
                name.max_width_chars = 8;
                box.append(name);
                const button = new Gtk.Button({child: box, css_classes: ['flat', 'tile'], tooltip_text: app.get_name()});
                button.connect('clicked', () => open(this.desktop, {app}));
                this._grid.attach(button, i % columns, Math.floor(i / columns), 1, 1);
            });
    }

    stop() {
        super.stop();
        if (this._signal)
            this._shell.disconnect(this._signal);
        this._signal = 0;
    }
});
