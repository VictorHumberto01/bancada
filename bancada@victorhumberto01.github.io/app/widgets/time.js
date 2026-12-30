import Adw from 'gi://Adw?version=1';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import {_, format, ngettext} from '../i18n.js';
import {Widget, Ring, accent, clear, clockTime, drawing, fontSize, heading, iconButton, isoDay,
    label, notify, now, placeholder, rgba, setColor} from './base.js';
import {form, group, listEditor, pickCity, spin} from './dialogs.js';
import {isSouth} from './places.js';

const TAU = 2 * Math.PI;

export const Clock = GObject.registerClass(
class BancadaClock extends Widget {
    _init(config, desktop) {
        super._init(config, desktop, 1);
        this._time = label('', 'clock', 'numeric');
        this._time.vexpand = true;
        this._time.valign = Gtk.Align.END;
        this._date = new Gtk.Label({
            css_classes: ['dimmed'], vexpand: true, valign: Gtk.Align.START,
            wrap: true, justify: Gtk.Justification.CENTER,
        });
        this.body.append(this._time);
        this.body.append(this._date);
    }

    arrange() {
        fontSize(this._time, Math.min(this.w / 3.3, this.h / 2));
        fontSize(this._date, Math.clamp(this.h / 9, 13, 22));
        this._date.visible = this.h > 85;
        this._time.valign = this._date.visible ? Gtk.Align.END : Gtk.Align.CENTER;
    }

    refresh() {
        const date = now();
        const time = clockTime(date);
        // Mudar o texto redesenha: só uma vez por minuto
        if (time === this._time.label)
            return;
        this._time.label = time;
        // Translators: date format, see strftime
        this._date.label = date.format(_('%A, %B %-d'));
    }
});

function face(cr, w, h, fg, date, {seconds = false, night = false} = {}) {
    const r = Math.min(w, h) / 2 - 1;
    cr.translate(w / 2, h / 2);
    setColor(cr, fg, night ? 0.75 : 0.07);
    cr.arc(0, 0, r, 0, TAU);
    cr.fill();
    const ink = night ? rgba('white') : fg;
    for (let i = 0; i < 60; i++) {
        const hour = i % 5 === 0;
        if (!hour && r < 60)
            continue;
        const a = i * TAU / 60;
        setColor(cr, ink, hour ? 0.75 : 0.25);
        cr.setLineWidth(hour ? Math.max(1.5, r / 45) : 1);
        cr.moveTo(Math.sin(a) * r * 0.93, -Math.cos(a) * r * 0.93);
        cr.lineTo(Math.sin(a) * r * (hour ? 0.83 : 0.89), -Math.cos(a) * r * (hour ? 0.83 : 0.89));
        cr.stroke();
    }
    const hand = (turn, length, width, color) => {
        setColor(cr, color);
        cr.setLineWidth(width);
        cr.setLineCap(1);
        cr.moveTo(0, 0);
        cr.lineTo(Math.sin(turn * TAU) * r * length, -Math.cos(turn * TAU) * r * length);
        cr.stroke();
    };
    const minutes = date.get_hour() % 12 * 60 + date.get_minute();
    hand(minutes / 720, 0.5, Math.max(2.5, r / 14), ink);
    hand(minutes % 60 / 60, 0.76, Math.max(2, r / 20), ink);
    if (seconds)
        hand(date.get_second() / 60, 0.82, Math.max(1, r / 50), accent());
    setColor(cr, seconds ? accent() : ink);
    cr.arc(0, 0, Math.max(2, r / 20), 0, TAU);
    cr.fill();
}

export const Analog = GObject.registerClass(
class BancadaAnalog extends Widget {
    _init(config, desktop) {
        super._init(config, desktop, 1);
        this._face = drawing(80, 80, (cr, w, h, fg) => face(cr, w, h, fg, now(), {seconds: true}));
        this._face.vexpand = this._face.hexpand = true;
        this.body.append(this._face);
    }

    refresh() {
        this._face.queue_draw();
    }
});

export const World = GObject.registerClass(
class BancadaWorld extends Widget {
    _init(config, desktop) {
        super._init(config, desktop, 20);
        config.cities ??= [
            {name: _('London'), tz: 'Europe/London'}, {name: _('New York'), tz: 'America/New_York'},
            {name: _('Tokyo'), tz: 'Asia/Tokyo'}, {name: _('Sydney'), tz: 'Australia/Sydney'},
        ];
        this._grid = new Gtk.Grid({
            column_homogeneous: true, row_homogeneous: true, vexpand: true, hexpand: true,
            row_spacing: 8, column_spacing: 8,
        });
        this.body.append(this._grid);
    }

    arrange() {
        clear(this._grid);
        const {cities} = this.config;
        const most = Math.max(1, Math.min(Math.floor(this.w / 82), cities.length));
        const room = Math.max(1, Math.floor(this.h / 122));
        const layout = columns => {
            const rows = Math.max(1, Math.min(room, Math.ceil(cities.length / columns)));
            return {columns, rows, shown: Math.min(cities.length, columns * rows),
                size: Math.clamp(Math.min(this.w / columns - 12, this.h / rows - 58), 44, 150)};
        };
        // Mais cidades à vista primeiro; depois, os maiores mostradores
        const {columns, rows, size} = Array.from({length: most}, (_x, i) => layout(i + 1))
            .sort((a, b) => b.shown - a.shown || b.size - a.size)[0];
        const narrow = this.w / columns < 110;
        this._shown = cities.slice(0, columns * rows).map((city, i) => {
            const zone = GLib.TimeZone.new_identifier(city.tz) ?? GLib.TimeZone.new_local();
            const dial = drawing(size, size, (cr, w, h, fg) => {
                const date = GLib.DateTime.new_now(zone);
                const hour = date.get_hour();
                face(cr, w, h, fg, date, {night: hour < 6 || hour >= 18});
            });
            const time = label('', 'numeric', 'caption-heading');
            const away = label('', 'dimmed', 'caption');
            const box = new Gtk.Box({
                orientation: Gtk.Orientation.VERTICAL, valign: Gtk.Align.CENTER, spacing: 1,
            });
            [dial, label(city.name, 'caption-heading'), time, away].forEach(w => box.append(w));
            this._grid.attach(box, i % columns, Math.floor(i / columns), 1, 1);
            return {zone, dial, time, away, narrow};
        });
        this.refresh();
    }

    refresh() {
        const here = now();
        for (const {zone, dial, time, away, narrow} of this._shown ?? []) {
            const date = GLib.DateTime.new_now(zone);
            const text = clockTime(date);
            if (time.label === text)
                continue;
            time.label = text;
            const hours = (date.get_utc_offset() - here.get_utc_offset()) / 3.6e9;
            const day = Math.sign(isoDay(date).localeCompare(isoDay(here)));
            const shift = `${hours < 0 ? '−' : '+'}${Math.abs(hours)} h`;
            away.label = hours === 0 ? _('Same time')
                : day === 0 || narrow ? shift : `${shift} · ${day > 0 ? _('Tomorrow') : _('Yesterday')}`;
            dial.queue_draw();
        }
    }

    edit() {
        const {cities} = this.config;
        const add = new Adw.ButtonRow({title: _('Add City…'), start_icon_name: 'list-add-symbolic'});
        const list = listEditor(_('Cities'), '', cities, {text: c => c.name, max: 0});
        const dialog = form(this.desktop, _('World Clock'), [list, group('', [add])], () => {
            this.save();
            this.arrange();
        });
        add.connect('activated', () => pickCity(this.desktop, city => {
            cities.push(city);
            dialog.close();
            this.save();
            this.arrange();
        }));
    }
});

export const Calendar = GObject.registerClass(
class BancadaCalendar extends Widget {
    _init(config, desktop) {
        super._init(config, desktop, 60);
        this._calendar = new Gtk.Calendar({vexpand: true, hexpand: true});
        this._weekday = label('', 'accent', 'heading');
        this._number = label('', 'numeric', 'clock');
        this._month = label('', 'dimmed');
        this._day = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL, valign: Gtk.Align.CENTER, vexpand: true,
        });
        [this._weekday, this._number, this._month].forEach(w => this._day.append(w));
        this.body.append(this._day);
        this.body.append(this._calendar);
    }

    arrange() {
        const month = this.w >= 230 && this.h >= 215;
        this._calendar.visible = month;
        this._day.visible = !month;
        fontSize(this._number, Math.min(this.h * 0.5, this.w * 0.5));
    }

    refresh() {
        const date = now();
        const today = isoDay(date);
        if (today === this._today)
            return;
        this._today = today;
        this._calendar.set_date(date);
        this._weekday.label = date.format('%A');
        this._number.label = date.format('%-d');
        this._month.label = date.format('%OB');
    }
});

export const Year = GObject.registerClass(
class BancadaYear extends Widget {
    _init(config, desktop) {
        super._init(config, desktop, 60);
        this._left = label('', 'dimmed', 'numeric');
        this._head = heading('', this._left);
        this._dots = drawing(80, 60, (cr, w, h, fg) => this._draw(cr, w, h, fg));
        this._dots.vexpand = this._dots.hexpand = true;
        this.body.append(this._head);
        this.body.append(this._dots);
    }

    refresh() {
        const date = now();
        const today = date.get_day_of_year();
        if (today === this._today)
            return;
        this._today = today;
        this._total = GLib.Date.is_leap_year(date.get_year()) ? 366 : 365;
        const left = this._total - today;
        this._head.title.label = `${date.get_year()}`;
        this._left.label = format(ngettext('%d day left', '%d days left', left), left);
        this._dots.queue_draw();
    }

    // Um ponto por dia do ano
    _draw(cr, w, h, fg) {
        if (!this._total)
            return;
        let columns = 1;
        while (Math.ceil(this._total / columns) * (w / columns) > h)
            columns++;
        const step = w / columns;
        for (let day = 1; day <= this._total; day++) {
            const x = ((day - 1) % columns + 0.5) * step;
            const y = (Math.floor((day - 1) / columns) + 0.5) * step;
            if (day === this._today)
                setColor(cr, accent());
            else
                setColor(cr, fg, day < this._today ? 0.6 : 0.14);
            cr.arc(x, y, step * (day === this._today ? 0.44 : 0.32), 0, TAU);
            cr.fill();
        }
    }
});

const LUNATION = 29.530588853;
// Lua nova de 6 de janeiro de 2000, 18h14 UTC
const NEW_MOON = 947182440;

export const Moon = GObject.registerClass(
class BancadaMoon extends Widget {
    _init(config, desktop) {
        super._init(config, desktop, 600);
        this._south = isSouth();
        this._disc = drawing(70, 70, (cr, w, h) => this._draw(cr, w, h));
        this._disc.vexpand = this._disc.hexpand = true;
        this._name = label('', 'heading');
        this._next = label('', 'dimmed', 'caption');
        this.body.append(this._disc);
        this.body.append(this._name);
        this.body.append(this._next);
    }

    refresh() {
        const age = ((now().to_unix() - NEW_MOON) / 86400 % LUNATION + LUNATION) % LUNATION;
        this._phase = age / LUNATION;
        this._name.label = [_('New Moon'), _('Waxing Crescent'), _('First Quarter'), _('Waxing Gibbous'),
            _('Full Moon'), _('Waning Gibbous'), _('Last Quarter'), _('Waning Crescent')][
            Math.round(this._phase * 8) % 8];
        const days = Math.round((LUNATION * 1.5 - age) % LUNATION);
        this._next.label = days === 0 ? _('Full moon today')
            : format(ngettext('Full moon in %d day', 'Full moon in %d days', days), days);
        this._disc.queue_draw();
    }

    _draw(cr, w, h) {
        const r = Math.min(w, h) / 2 - 3;
        cr.translate(w / 2, h / 2);
        if (this._south)
            cr.rotate(Math.PI);
        setColor(cr, rgba('#3d3846'));
        cr.arc(0, 0, r, 0, TAU);
        cr.fill();
        // Metade iluminada mais a elipse do terminador
        const waxing = this._phase < 0.5;
        const bulge = Math.cos(this._phase * TAU);
        setColor(cr, rgba('#f6f0d8'));
        cr.save();
        if (!waxing)
            cr.scale(-1, 1);
        cr.arc(0, 0, r, -Math.PI / 2, Math.PI / 2);
        for (let i = 0; i <= 40; i++) {
            const a = Math.PI / 2 - i / 40 * Math.PI;
            cr.lineTo(Math.cos(a) * r * bulge, Math.sin(a) * r);
        }
        cr.closePath();
        cr.fillPreserve();
        cr.clip();
        setColor(cr, rgba('#c9c2a5'), 0.55);
        for (const [x, y, size] of [[-0.35, -0.3, 0.2], [0.25, -0.45, 0.13], [0.4, 0.1, 0.22],
            [-0.15, 0.35, 0.16], [0.1, -0.05, 0.1], [-0.55, 0.15, 0.1], [0.2, 0.65, 0.12]]) {
            cr.arc(x * r, y * r, size * r, 0, TAU);
            cr.fill();
        }
        cr.restore();
    }
});

const elapsed = seconds => {
    const total = Math.max(0, Math.floor(seconds));
    const part = n => `${n}`.padStart(2, '0');
    const hours = Math.floor(total / 3600);
    return `${hours ? `${hours}:` : ''}${part(Math.floor(total / 60) % 60)}:${part(total % 60)}`;
};
const clockSeconds = () => GLib.get_real_time() / GLib.USEC_PER_SEC;

export const Stopwatch = GObject.registerClass(
class BancadaStopwatch extends Widget {
    _init(config, desktop) {
        super._init(config, desktop, 1);
        config.total ??= 0;
        config.laps ??= [];
        this._time = label('', 'clock', 'numeric');
        this._time.vexpand = true;
        this._toggle = iconButton('media-playback-start-symbolic', '', () => this._run(), 'suggested-action');
        this._lap = iconButton('list-add-symbolic', _('Lap'), () => {
            config.laps.unshift(this._now());
            config.laps.length = Math.min(config.laps.length, 20);
            this._changed();
        });
        this._reset = iconButton('view-refresh-symbolic', _('Reset'), () => {
            Object.assign(config, {total: 0, since: null, laps: []});
            this._changed();
        });
        const buttons = new Gtk.Box({spacing: 8, halign: Gtk.Align.CENTER});
        [this._reset, this._toggle, this._lap].forEach(b => buttons.append(b));
        this._laps = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 2});
        [this._time, buttons, this._laps].forEach(w => this.body.append(w));
    }

    _now() {
        const {total, since} = this.config;
        return total + (since ? clockSeconds() - since : 0);
    }

    _run() {
        this.config.total = this._now();
        this.config.since = this.config.since ? null : clockSeconds();
        this._changed();
    }

    _changed() {
        this.save();
        this._list();
        this.refresh();
    }

    _list() {
        clear(this._laps);
        const {laps} = this.config;
        const room = Math.max(0, Math.floor((this.h - 125) / 22));
        laps.slice(0, room).forEach((lap, i) => {
            const row = heading(format(_('Lap %d'), laps.length - i), label(elapsed(lap - (laps[i + 1] ?? 0)), 'numeric'));
            row.title.css_classes = ['dimmed'];
            this._laps.append(row);
        });
    }

    arrange() {
        fontSize(this._time, Math.min(this.w / 4.6, this.h / 3));
        this._list();
    }

    refresh() {
        const running = !!this.config.since;
        this._time.label = elapsed(this._now());
        this._toggle.icon_name = running ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
        this._toggle.tooltip_text = running ? _('Pause') : _('Start');
        this._lap.sensitive = running;
        this._reset.sensitive = this._now() > 0;
    }
});

export const Pomodoro = GObject.registerClass(
class BancadaPomodoro extends Widget {
    _init(config, desktop) {
        super._init(config, desktop, 1);
        config.focus ??= 25;
        config.rest ??= 5;
        config.done ??= 0;
        config.phase ??= 'focus';
        this._alarm = 0;
        this._time = label('', 'clock', 'numeric');
        this._phase = label('', 'caption', 'dimmed');
        const center = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL});
        center.append(this._time);
        center.append(this._phase);
        this._ring = new Ring(100, 8, center);
        this._ring.vexpand = true;
        this._toggle = iconButton('media-playback-start-symbolic', '', () => this._run(), 'suggested-action');
        this._buttons = new Gtk.Box({spacing: 8, halign: Gtk.Align.CENTER, valign: Gtk.Align.CENTER});
        this._buttons.append(iconButton('view-refresh-symbolic', _('Reset'), () => this._set(config.phase, false)));
        this._buttons.append(this._toggle);
        this._buttons.append(iconButton('media-skip-forward-symbolic', _('Skip'), () => this._next(false)));
        this._count = label('', 'caption', 'dimmed');
        this.body.append(this._ring);
        this.body.append(this._buttons);
        this.body.append(this._count);
        this._arm();
    }

    get _length() {
        return this.config[this.config.phase] * 60;
    }

    get _left() {
        const {ends, left} = this.config;
        return ends ? Math.max(0, ends - clockSeconds()) : left ?? this._length;
    }

    // O aviso toca mesmo com a área de trabalho coberta por janelas
    _arm() {
        if (this._alarm)
            GLib.source_remove(this._alarm);
        this._alarm = 0;
        if (!this.config.ends)
            return;
        this._alarm = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, Math.ceil(this._left), () => {
            this._alarm = 0;
            this._next(true);
            return GLib.SOURCE_REMOVE;
        });
    }

    _set(phase, start) {
        this.config.phase = phase;
        this.config.left = this._length;
        this.config.ends = start ? clockSeconds() + this._length : null;
        this._arm();
        this.save();
        this.refresh();
    }

    _run() {
        const left = this._left;
        this.config.left = left;
        this.config.ends = this.config.ends ? null : clockSeconds() + left;
        this._arm();
        this.save();
        this.refresh();
    }

    _next(finished) {
        const focus = this.config.phase === 'focus';
        if (finished) {
            if (focus)
                this.config.done++;
            notify(focus ? _('Focus finished') : _('Break finished'),
                focus ? _('Time for a break') : _('Ready for another round?'), 'alarm-symbolic');
        }
        this._set(focus ? 'rest' : 'focus', finished && focus);
    }

    arrange() {
        // Largo e baixo: anel de um lado, botões do outro
        const wide = this.w > this.h * 1.5;
        this.body.orientation = wide ? Gtk.Orientation.HORIZONTAL : Gtk.Orientation.VERTICAL;
        this._ring.hexpand = this._buttons.hexpand = wide;
        this._count.visible = !wide && this.h > 210;
        const size = Math.min(wide ? this.w / 2 : this.w, this.h - (wide ? 0 : this._count.visible ? 76 : 48));
        this._ring.resize(Math.max(70, size));
        fontSize(this._time, Math.max(16, size / 4.4));
        this._phase.visible = size > 95;
    }

    refresh() {
        const {phase, ends, done} = this.config;
        // O computador pode ter dormido durante a contagem
        if (ends && this._left <= 0) {
            this._next(true);
            return;
        }
        const left = this._left;
        this._time.label = elapsed(Math.ceil(left));
        this._phase.label = phase === 'focus' ? _('Focus') : _('Break');
        this._ring.update(left / this._length, phase === 'focus' ? null : rgba('#2ec27e'));
        this._toggle.icon_name = ends ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
        this._toggle.tooltip_text = ends ? _('Pause') : _('Start');
        this._count.label = done ? format(ngettext('%d round finished', '%d rounds finished', done), done) : '';
    }

    edit() {
        const {config} = this;
        form(this.desktop, _('Pomodoro'), [group(_('Minutes'), [
            spin(_('Focus'), config.focus, 1, 180, v => (config.focus = v)),
            spin(_('Break'), config.rest, 1, 60, v => (config.rest = v)),
        ])], () => {
            if (config.ends)
                this.save();
            else
                this._set(config.phase, false);
        });
    }

    stop() {
        super.stop();
        if (this._alarm)
            GLib.source_remove(this._alarm);
        this._alarm = 0;
    }
});

export const Countdown = GObject.registerClass(
class BancadaCountdown extends Widget {
    _init(config, desktop) {
        super._init(config, desktop, 60);
        this._build();
    }

    _build() {
        clear(this.body);
        this._number = null;
        if (!this.config.date) {
            this.body.append(placeholder('x-office-calendar-symbolic', _('Count the days to something'),
                _('Choose…'), () => this.edit()));
            return;
        }
        this._title = label(this.config.title || _('Countdown'), 'heading', 'accent');
        this._number = label('', 'clock', 'numeric');
        this._number.vexpand = true;
        this._text = label('', 'dimmed');
        [this._title, this._number, this._text].forEach(w => this.body.append(w));
        this.arrange();
        this.refresh();
    }

    arrange() {
        if (this._number)
            fontSize(this._number, Math.min(this.w / 2.6, this.h * 0.48));
    }

    refresh() {
        if (!this._number)
            return;
        const [y, m, d] = this.config.date.split('-').map(Number);
        const today = now();
        const day = (a, b, c) => GLib.Date.new_dmy(c, b, a).get_julian();
        const days = day(y, m, d) - day(today.get_year(), today.get_month(), today.get_day_of_month());
        const count = Math.abs(days);
        this._number.label = days === 0 ? '🎉' : `${count}`;
        this._text.label = days === 0 ? _('It is today!') : days > 0
            ? ngettext('day to go', 'days to go', count) : ngettext('day ago', 'days ago', count);
    }

    edit() {
        const title = new Adw.EntryRow({title: _('Title'), text: this.config.title ?? ''});
        const calendar = new Gtk.Calendar({margin_top: 6, margin_bottom: 6, margin_start: 6, margin_end: 6});
        if (this.config.date) {
            const [y, m, d] = this.config.date.split('-').map(Number);
            calendar.set_date(GLib.DateTime.new_local(y, m, d, 12, 0, 0));
        }
        const before = isoDay(calendar.get_date());
        form(this.desktop, _('Countdown'), [
            group('', [title]),
            group(_('Date'), [new Adw.PreferencesRow({child: calendar, activatable: false})]),
        ], () => {
            this.config.title = title.text.trim();
            // Fechar sem escolher nada não cria uma contagem para hoje
            if (this.config.date || this.config.title || isoDay(calendar.get_date()) !== before)
                this.config.date = isoDay(calendar.get_date());
            this.save();
            this._build();
        });
    }
});
