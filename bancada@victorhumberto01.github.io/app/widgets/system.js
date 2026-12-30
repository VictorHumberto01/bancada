import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import {_, format} from '../i18n.js';
import * as Power from './power.js';
import {Ring, Widget, accent, clear, drawing, heading, label, placeholder, rgba, sparkline} from './base.js';

const SAMPLES = 40;

const read = path => new TextDecoder().decode(GLib.file_get_contents(path)[1]);
const push = (values, value) => {
    values.push(value);
    if (values.length > SAMPLES)
        values.shift();
};

export const System = GObject.registerClass(
class BancadaSystem extends Widget {
    _init(config, desktop) {
        super._init(config, desktop, 3);
        this.body.spacing = 8;
        this._history = [];
        this._rows = Object.fromEntries([['cpu', _('Processor')], ['memory', _('Memory')], ['disk', _('Disk')]]
            .map(([id, name]) => {
                const value = label('', 'numeric', 'dimmed');
                const bar = new Gtk.ProgressBar({hexpand: true});
                bar.update_property([Gtk.AccessibleProperty.LABEL], [name]);
                const row = new Gtk.Box({
                    orientation: Gtk.Orientation.VERTICAL, spacing: 4, vexpand: true, valign: Gtk.Align.CENTER,
                });
                const top = heading(name, value);
                top.title.css_classes = [];
                row.append(top);
                row.append(bar);
                this.body.append(row);
                return [id, {row, value, bar}];
            }));
        this._graph = drawing(60, 60, (cr, w, h) => sparkline(cr, w, h, this._history, 1, accent(), SAMPLES));
        this._graph.vexpand = true;
        this.body.append(this._graph);
    }

    arrange() {
        const graph = this.h > 230;
        this._graph.visible = graph;
        // Com o gráfico, as barras ficam juntas no alto
        for (const {row} of Object.values(this._rows))
            row.vexpand = !graph;
        this._narrow = this.w < 200;
    }

    _show(id, fraction, text) {
        const {value, bar} = this._rows[id];
        value.label = this._narrow ? `${Math.round(fraction * 100)}%` : text;
        bar.fraction = Math.clamp(fraction, 0, 1);
        if (fraction > 0.9)
            bar.add_css_class('error');
        else
            bar.remove_css_class('error');
    }

    refresh() {
        const times = read('/proc/stat').split('\n')[0].trim().split(/\s+/).slice(1, 9).map(Number);
        const total = times.reduce((a, b) => a + b, 0);
        const idle = times[3] + times[4];
        if (this._last) {
            const [lastTotal, lastIdle] = this._last;
            const used = total > lastTotal ? 1 - (idle - lastIdle) / (total - lastTotal) : 0;
            this._show('cpu', used, `${Math.round(used * 100)}%`);
            push(this._history, used);
            this._graph.queue_draw();
        }
        this._last = [total, idle];

        const memory = read('/proc/meminfo');
        const amount = name => Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(memory)?.[1] ?? 0) * 1024;
        const size = amount('MemTotal');
        const taken = size - amount('MemAvailable');
        this._show('memory', taken / size, `${GLib.format_size(taken)} / ${GLib.format_size(size)}`);

        Gio.File.new_for_path(GLib.get_home_dir()).query_filesystem_info_async(
            'filesystem::size,filesystem::free', GLib.PRIORITY_DEFAULT, null, (file, res) => {
                try {
                    const info = file.query_filesystem_info_finish(res);
                    const all = info.get_attribute_uint64('filesystem::size');
                    const free = info.get_attribute_uint64('filesystem::free');
                    this._show('disk', 1 - free / all, format(_('%s free'), GLib.format_size(free)));
                } catch (e) {
                    console.debug(e.message);
                }
            });
    }
});

export const Network = GObject.registerClass(
class BancadaNetwork extends Widget {
    _init(config, desktop) {
        super._init(config, desktop, 2);
        this.body.spacing = 8;
        this._lines = [['down', _('Download'), null], ['up', _('Upload'), rgba('#ff7800')]].map(([id, name, color]) => {
            const value = label('', 'numeric');
            const values = [];
            const graph = drawing(60, 24, (cr, w, h) =>
                sparkline(cr, w, h, values, Math.max(20000, ...values), color ?? accent(), SAMPLES));
            graph.vexpand = true;
            const top = heading(`${id === 'down' ? '↓' : '↑'} ${name}`, value);
            this.body.append(top);
            this.body.append(graph);
            return {top, name, value, values, graph};
        });
    }

    arrange() {
        this._lines.forEach(({top, name}, i) =>
            (top.title.label = this.w < 200 ? '↓↑'[i] : `${'↓↑'[i]} ${name}`));
    }

    refresh() {
        // Só placas de verdade: VPN e contêineres contariam em dobro
        const totals = [0, 0];
        for (const line of read('/proc/net/dev').split('\n').slice(2)) {
            const [name, rest] = line.split(':');
            if (!rest || !GLib.file_test(`/sys/class/net/${name.trim()}/device`, GLib.FileTest.EXISTS))
                continue;
            const numbers = rest.trim().split(/\s+/).map(Number);
            totals[0] += numbers[0];
            totals[1] += numbers[8];
        }
        const time = GLib.get_monotonic_time() / GLib.USEC_PER_SEC;
        if (this._last) {
            const [lastTime, last] = this._last;
            this._lines.forEach(({value, values, graph}, i) => {
                const rate = Math.max(0, (totals[i] - last[i]) / Math.max(0.5, time - lastTime));
                value.label = `${GLib.format_size(rate)}/s`;
                push(values, rate);
                graph.queue_draw();
            });
        }
        this._last = [time, totals];
    }
});

export const Batteries = GObject.registerClass(
class BancadaBatteries extends Widget {
    _init(config, desktop) {
        super._init(config, desktop, 60);
        this._devices = [];
        this._wait = 0;
        this._grid = new Gtk.Grid({
            column_homogeneous: true, row_homogeneous: true, vexpand: true, hexpand: true,
            row_spacing: 6, column_spacing: 6,
        });
        this.body.append(this._grid);
        this._forget = Power.watch(() => {
            if (!this.active || this._wait)
                return;
            // Quem acabou de conectar leva um instante para responder
            this._wait = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
                this._wait = 0;
                this.refresh();
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    refresh() {
        Power.batteries().then(devices => {
            const text = JSON.stringify(devices);
            if (text === this._shown)
                return;
            this._shown = text;
            this._devices = devices;
            this.arrange();
        }).catch(e => console.debug(e.message));
    }

    // Todos os aparelhos aparecem: o texto cede lugar antes de os anéis ficarem miúdos
    _best(count) {
        const options = [];
        for (let columns = 1; columns <= count; columns++) {
            const rows = Math.ceil(count / columns);
            const width = (this.w - 6 * (columns - 1)) / columns;
            const height = (this.h - 6 * (rows - 1)) / rows;
            options.push({columns, named: true, size: Math.min(width, height - 42, 120)},
                {columns, named: false, size: Math.min(width, height - 22, 120)});
        }
        options.sort((a, b) => b.size - a.size);
        return options.find(o => o.named && o.size >= 46) ?? options[0];
    }

    arrange() {
        clear(this._grid);
        const count = this._devices.length;
        if (count === 0) {
            this._grid.attach(placeholder('battery-symbolic', _('No batteries found')), 0, 0, 1, 1);
            return;
        }
        const {columns, named, size} = this._best(count);
        this._devices.forEach(({name, icon, hint, percent, charging}, i) => {
            const image = new Gtk.Image({icon_name: `${icon}-symbolic`, pixel_size: Math.round(size * 0.36)});
            const ring = new Ring(Math.max(24, Math.floor(size)), Math.max(4, size / 12), image);
            ring.update((percent ?? 0) / 100, charging ? rgba('#2ec27e') : percent <= 15 ? rgba('#e01b24') : null);
            const value = percent === null ? '–' : `${Math.round(percent)}%${charging ? ' ⚡' : ''}`;
            const box = new Gtk.Box({
                orientation: Gtk.Orientation.VERTICAL, spacing: 2, valign: Gtk.Align.CENTER, tooltip_text: hint,
            });
            box.append(ring);
            box.append(label(value, 'heading', 'numeric'));
            if (named)
                box.append(label(name, 'caption', 'dimmed'));
            this._grid.attach(box, i % columns, Math.floor(i / columns), 1, 1);
        });
    }

    stop() {
        super.stop();
        this._forget();
        if (this._wait)
            GLib.source_remove(this._wait);
        this._wait = 0;
    }
});

export const Controls = GObject.registerClass(
class BancadaControls extends Widget {
    _init(config, desktop) {
        super._init(config, desktop);
        this._grid = new Gtk.Grid({
            column_homogeneous: true, row_homogeneous: true, vexpand: true, hexpand: true,
            row_spacing: 6, column_spacing: 6,
        });
        this.body.append(this._grid);
        const source = Gio.SettingsSchemaSource.get_default();
        this._buttons = [
            ['weather-clear-night-symbolic', _('Dark Style'), 'org.gnome.desktop.interface', 'color-scheme',
                ['s', 'prefer-dark', 'default']],
            ['night-light-symbolic', _('Night Light'), 'org.gnome.settings-daemon.plugins.color', 'night-light-enabled',
                ['b', true, false]],
            ['notifications-disabled-symbolic', _('Do Not Disturb'), 'org.gnome.desktop.notifications', 'show-banners',
                ['b', false, true]],
            ['media-playback-start-symbolic', _('Animations'), 'org.gnome.desktop.interface', 'enable-animations',
                ['b', true, false]],
        ].filter(([, , schema]) => source.lookup(schema, true)).map(([icon, name, schema, key, [type, on, off]]) => {
            const settings = new Gio.Settings({schema_id: schema});
            const button = new Gtk.ToggleButton({
                icon_name: icon, css_classes: ['circular', 'control'], halign: Gtk.Align.CENTER, tooltip_text: name,
            });
            const update = () => (button.active = settings.get_value(key).unpack() === on);
            update();
            const signal = settings.connect(`changed::${key}`, update);
            button.connect('toggled', () => {
                const value = button.active ? on : off;
                if (settings.get_value(key).unpack() !== value)
                    settings.set_value(key, new GLib.Variant(type, value));
            });
            const text = label(name, 'caption');
            const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 4, valign: Gtk.Align.CENTER});
            box.append(button);
            box.append(text);
            return {box, settings, signal};
        });
    }

    arrange() {
        clear(this._grid);
        const columns = this.w > this.h * 1.6 ? 4 : 2;
        this._buttons.forEach(({box}, i) =>
            this._grid.attach(box, i % columns, Math.floor(i / columns), 1, 1));
    }

    stop() {
        super.stop();
        this._buttons.splice(0).forEach(({settings, signal}) => settings.disconnect(signal));
    }
});
