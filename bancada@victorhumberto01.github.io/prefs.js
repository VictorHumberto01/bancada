import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import {LEGACY} from './legacyList.js';

export default class BancadaPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;
        window.set_default_size(600, 720);

        const combo = (key, title, options, subtitle = '') => {
            const row = new Adw.ComboRow({
                title, subtitle, model: Gtk.StringList.new(options.map(([, name]) => name)),
            });
            const update = () => {
                row.selected = options.findIndex(([id]) => id === settings.get_string(key));
            };
            update();
            settings.connect(`changed::${key}`, update);
            row.connect('notify::selected', () => settings.set_string(key, options[row.selected][0]));
            return row;
        };
        const toggle = (key, title, subtitle = '') => {
            const row = new Adw.SwitchRow({title, subtitle});
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            return row;
        };
        const group = (title, rows, description = '') => {
            const result = new Adw.PreferencesGroup({title, description});
            rows.forEach(row => result.add(row));
            return result;
        };

        const page = new Adw.PreferencesPage();
        page.add(group(_('Icons'), [
            combo('icon-size', _('Size'), [
                ['small', _('Small')], ['standard', _('Standard')], ['large', _('Large')]]),
            combo('start-corner', _('New icons start at'), [
                ['top-left', _('Top left')], ['top-right', _('Top right')],
                ['bottom-left', _('Bottom left')], ['bottom-right', _('Bottom right')]]),
            toggle('dark-text', _('Dark text'), _('For light wallpapers')),
        ]));
        const scale = new Gtk.Scale({
            adjustment: new Gtk.Adjustment({lower: 50, upper: 130, step_increment: 5, page_increment: 10}),
            draw_value: true, value_pos: Gtk.PositionType.LEFT, width_request: 260, valign: Gtk.Align.CENTER,
        });
        scale.set_format_value_func((_s, value) => `${Math.round(value)}%`);
        scale.add_mark(100, Gtk.PositionType.BOTTOM, null);
        const showScale = () => scale.set_value(settings.get_int('widget-scale'));
        showScale();
        settings.connect('changed::widget-scale', showScale);
        scale.connect('value-changed', () => {
            const value = Math.round(scale.get_value() / 5) * 5;
            if (value !== settings.get_int('widget-scale'))
                settings.set_int('widget-scale', value);
        });
        const scaleRow = new Adw.ActionRow({title: _('Scale'), subtitle: _('Does not change the icons')});
        scaleRow.add_suffix(scale);
        page.add(group(_('Widgets'), [scaleRow]));
        page.add(group(_('Organization'), [
            combo('stacks', _('Stacks'), [
                ['none', _('Off')], ['kind', _('By kind')], ['modified', _('By date modified')]],
            _('Group files into piles that open with a click')),
            combo('sort-by', _('Sort by'), [
                ['name', _('Name')], ['modified', _('Date modified')],
                ['kind', _('Kind')], ['size', _('Size')]]),
            toggle('keep-arranged', _('Keep arranged'), _('Icons cannot be moved freely')),
        ]));
        page.add(group(_('Show on the Desktop'), [
            toggle('show-home', _('Home')),
            toggle('show-trash', _('Trash')),
            toggle('show-volumes', _('External drives')),
            toggle('show-network', _('Network locations')),
        ]));

        const shell = new Gio.Settings({schema_id: 'org.gnome.shell'});
        const button = new Gtk.Button({label: _('Import'), valign: Gtk.Align.CENTER});
        const row = new Adw.ActionRow({
            title: _('Import older setup'),
            subtitle: _('Positions and settings from %s. If one of them is on, it will be turned off.')
                .format(LEGACY.map(([, name]) => name).join(', ')),
        });
        row.add_suffix(button);
        button.connect('clicked', () => {
            const enabled = shell.get_strv('enabled-extensions');
            if (LEGACY.some(([uuid]) => enabled.includes(uuid)))
                settings.set_boolean('replace-legacy', true);
            else
                settings.set_boolean('imported', false);
            window.add_toast(new Adw.Toast({title: _('Import requested')}));
        });
        page.add(group(_('Other Extensions'), [row]));
        window.add(page);
    }
}
