import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk?version=4.0';
import {_, format, plain} from '../i18n.js';
import {cities} from './places.js';

// Janela de edição: vale assim que é fechada
export function form(desktop, title, groups, done) {
    const page = new Adw.PreferencesPage();
    groups.forEach(group => page.add(group));
    const view = new Adw.ToolbarView({content: page});
    view.add_top_bar(new Adw.HeaderBar());
    const dialog = new Adw.Dialog({title, child: view, content_width: 420, content_height: 480});
    dialog.connect('closed', done);
    dialog.present(desktop.current.window);
    return dialog;
}

export function group(title, rows, description = '') {
    const result = new Adw.PreferencesGroup({title, description});
    rows.forEach(row => result.add(row));
    return result;
}

export function spin(title, value, low, high, changed, subtitle = '') {
    const row = Adw.SpinRow.new_with_range(low, high, 1);
    row.title = title;
    row.subtitle = subtitle;
    row.value = value;
    row.connect('notify::value', () => changed(row.value));
    return row;
}

// Lista em que se digita para adicionar; items é alterada no lugar
export function listEditor(title, hint, items, {text, create, max = 50}) {
    const result = new Adw.PreferencesGroup({title});
    const entry = new Adw.EntryRow({title: hint, show_apply_button: true});
    const rows = [];
    const fill = () => {
        rows.splice(0).forEach(row => result.remove(row));
        for (const item of items) {
            const row = new Adw.ActionRow({title: text(item), use_markup: false});
            const remove = new Gtk.Button({
                icon_name: 'user-trash-symbolic', valign: Gtk.Align.CENTER, css_classes: ['flat'],
                tooltip_text: format(_('Remove %s'), text(item)),
            });
            remove.connect('clicked', () => {
                items.splice(items.indexOf(item), 1);
                fill();
            });
            row.add_suffix(remove);
            result.add(row);
            rows.push(row);
        }
        entry.visible = items.length < max;
        result.visible = items.length > 0 || max > 0;
    };
    const add = () => {
        if (!entry.text.trim())
            return;
        items.push(create(entry.text.trim()));
        entry.text = '';
        fill();
    };
    entry.connect('apply', add);
    entry.connect('entry-activated', add);
    result.add(entry);
    fill();
    return result;
}

export function pickFolder(desktop, start, chosen) {
    const dialog = new Gtk.FileDialog({title: _('Choose a Folder')});
    if (start)
        dialog.initial_folder = Gio.File.new_for_path(start);
    dialog.select_folder(desktop.current.window, null, (d, res) => {
        try {
            chosen(d.select_folder_finish(res).get_path());
        } catch {
            // Fechou sem escolher
        }
    });
}

export function pickCity(desktop, chosen) {
    const search = new Gtk.SearchEntry({
        placeholder_text: _('Search for a city'), hexpand: true,
    });
    const list = new Gtk.ListBox({
        css_classes: ['boxed-list'], selection_mode: Gtk.SelectionMode.NONE, valign: Gtk.Align.START,
        margin_start: 12, margin_end: 12, margin_top: 12, margin_bottom: 12,
    });
    const view = new Adw.ToolbarView({content: new Gtk.ScrolledWindow({child: list, vexpand: true})});
    const header = new Adw.HeaderBar({title_widget: search});
    view.add_top_bar(header);
    const dialog = new Adw.Dialog({
        title: _('Choose a City'), child: view, focus_widget: search, content_width: 420, content_height: 480,
    });
    let all = [];
    const fill = () => {
        list.remove_all();
        const words = plain(search.text.trim()).split(/\s+/);
        if (words[0].length < 2)
            return;
        const found = all.filter(c => words.every(w => (c.key ??= plain(`${c.name} ${c.country}`)).includes(w)))
            .sort((a, b) => b.key.startsWith(words[0]) - a.key.startsWith(words[0]) ||
                a.name.localeCompare(b.name)).slice(0, 30);
        for (const city of found) {
            const row = new Adw.ActionRow({
                title: city.name, subtitle: city.country, use_markup: false, activatable: true,
            });
            row.connect('activated', () => {
                dialog.close();
                chosen({name: city.name, lat: city.lat, lon: city.lon, tz: city.tz});
            });
            list.append(row);
        }
    };
    search.connect('search-changed', fill);
    cities().then(found => {
        all = found;
        fill();
    }).catch(e => desktop.toast(e.message));
    search.connect('stop-search', () => dialog.close());
    dialog.present(desktop.current.window);
}
