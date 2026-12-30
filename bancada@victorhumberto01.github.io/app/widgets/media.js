import Gdk from 'gi://Gdk?version=4.0';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import {_, format} from '../i18n.js';
import {Widget, clear, clockTime, fontSize, iconButton, label, placeholder} from './base.js';
import {pickCity, pickFolder} from './dialogs.js';
import {weather} from './places.js';
import {Art} from '../icons.js';
import * as Mpris from './mpris.js';

Gio._promisify(Gio.File.prototype, 'read_async');
Gio._promisify(GdkPixbuf.Pixbuf, 'new_from_stream_at_scale_async', 'new_from_stream_finish');

const COVER_SIZE = 512;

// Reduz já na leitura, para não guardar a imagem inteira na memória
export async function picture(file, size) {
    const stream = await file.read_async(GLib.PRIORITY_LOW, null);
    const pixbuf = await GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, size, size, true, null);
    stream.close_async(GLib.PRIORITY_LOW, null, null);
    return Gdk.Texture.new_for_pixbuf(pixbuf.apply_embedded_orientation());
}

export const Music = GObject.registerClass(
class BancadaMusic extends Widget {
    _init(config, desktop) {
        super._init(config, desktop, 1);
        this._cover = new Art({
            content_fit: Gtk.ContentFit.COVER, css_classes: ['cover'], overflow: Gtk.Overflow.HIDDEN,
        }, 48);
        this._fallback = new Gtk.Image({css_classes: ['cover', 'cover-empty'], pixel_size: 48});
        this._title = label('', 'heading');
        this._artist = label('', 'dimmed');
        const send = method => () => Mpris.current()?.send(method);
        this._previous = iconButton('media-skip-backward-symbolic', _('Previous'), send('Previous'));
        this._toggle = iconButton('media-playback-start-symbolic', '', send('PlayPause'));
        this._next = iconButton('media-skip-forward-symbolic', _('Next'), send('Next'));
        const buttons = new Gtk.Box({spacing: 6, halign: Gtk.Align.CENTER});
        [this._previous, this._toggle, this._next].forEach(b => buttons.append(b));
        this._bar = new Gtk.ProgressBar();
        this._info = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL, spacing: 4, hexpand: true, valign: Gtk.Align.CENTER,
        });
        [this._title, this._artist, this._bar, buttons].forEach(w => this._info.append(w));
        this._player = new Gtk.Box({spacing: 12, vexpand: true});
        [this._cover, this._fallback, this._info].forEach(w => this._player.append(w));
        this._empty = placeholder('audio-x-generic-symbolic', _('Nothing playing'));
        this.body.append(this._player);
        this.body.append(this._empty);
        this._forget = Mpris.listen(() => this._update());
        this._update();
    }

    arrange() {
        const wide = this.w > this.h * 1.3;
        const size = Math.floor(wide ? Math.min(this.h, this.w * 0.45) : Math.min(this.w, Math.max(36, this.h - 118)));
        this._player.orientation = wide ? Gtk.Orientation.HORIZONTAL : Gtk.Orientation.VERTICAL;
        this._player.spacing = wide ? 14 : 6;
        this._cover.fit(size, size);
        this._fallback.set_size_request(size, size);
        for (const art of [this._cover, this._fallback])
            art.halign = art.valign = Gtk.Align.CENTER;
        this._fallback.pixel_size = Math.round(size * 0.55);
        for (const text of [this._title, this._artist])
            text.xalign = wide ? 0 : 0.5;
        this._artist.visible = this.h > 130;
    }

    _update() {
        const player = Mpris.current();
        this._player.visible = !!player;
        this._empty.visible = !player;
        if (!player)
            return;
        this._title.label = player.title;
        this._artist.label = player.artist || player.appName;
        this._fallback.gicon = player.icon;
        this._toggle.icon_name = player.playing ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
        this._toggle.tooltip_text = player.playing ? _('Pause') : _('Play');
        this._next.sensitive = player.canNext;
        this._previous.sensitive = player.canPrevious;
        this._bar.visible = player.length > 0;
        if (player.art !== this._art) {
            this._art = player.art;
            this._load(player.art).catch(e => {
                console.debug(e.message);
                this._paint(null);
            });
        }
        this.refresh();
    }

    _paint(texture) {
        this._cover.paintable = texture;
        this._cover.visible = !!texture;
        this._fallback.visible = !texture;
    }

    async _load(url) {
        if (!url) {
            this._paint(null);
            return;
        }
        const texture = await picture(Gio.File.new_for_uri(url), COVER_SIZE);
        if (url === this._art)
            this._paint(texture);
    }

    refresh() {
        const player = Mpris.current();
        if (!player?.length || !this.active || !player.playing && this._still === player.title)
            return;
        this._still = player.playing ? null : player.title;
        player.position().then(position => {
            this._bar.fraction = Math.clamp(position / player.length, 0, 1);
        }).catch(() => {});
    }

    stop() {
        super.stop();
        this._forget();
    }
});

const PHOTO_SECONDS = 60;

export const Photos = GObject.registerClass(
class BancadaPhotos extends Widget {
    _init(config, desktop) {
        super._init(config, desktop, PHOTO_SECONDS);
        this.add_css_class('photos');
        this._stack = new Gtk.Stack({
            transition_type: Gtk.StackTransitionType.CROSSFADE, transition_duration: 700,
            hexpand: true, vexpand: true,
        });
        this.body.append(this._stack);
        const click = new Gtk.GestureClick();
        click.connect('released', () => this._list?.length && this._step());
        this._stack.add_controller(click);
        this._list = null;
    }

    get _folder() {
        return this.config.path ?? GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES);
    }

    _scan() {
        this._list = [];
        try {
            const folder = Gio.File.new_for_path(this._folder);
            const files = folder.enumerate_children('standard::name,standard::content-type,standard::is-hidden',
                Gio.FileQueryInfoFlags.NONE, null);
            for (let info = files.next_file(null); info; info = files.next_file(null)) {
                if (!info.get_is_hidden() && info.get_content_type()?.startsWith('image/'))
                    this._list.push(folder.get_child(info.get_name()));
            }
            files.close(null);
        } catch (e) {
            console.debug(e.message);
        }
        this._list.sort(() => Math.random() - 0.5);
    }

    refresh() {
        // Lê a pasta de novo a cada volta completa
        if (!this._list?.length)
            this._scan();
        if (this._list.length) {
            this._step();
            return;
        }
        this._swap(placeholder('image-x-generic-symbolic', _('No pictures in this folder'),
            _('Choose Folder…'), () => this.edit()));
    }

    _step() {
        const file = this._list.pop();
        this._load(file).catch(e => console.debug(`${file.get_path()}: ${e.message}`));
        if (!this._list.length)
            this._scan();
    }

    async _load(file) {
        const texture = await picture(file, Math.round(Math.max(this.w, this.h) * 1.6));
        this._swap(new Gtk.Picture({paintable: texture, content_fit: Gtk.ContentFit.COVER, can_shrink: true}));
    }

    _swap(child) {
        const old = this._stack.visible_child;
        this._stack.add_child(child);
        this._stack.visible_child = child;
        if (old) {
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
                if (old.get_parent() === this._stack)
                    this._stack.remove(old);
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    edit() {
        pickFolder(this.desktop, this._folder, path => {
            this.config.path = path;
            this.save();
            this._list = null;
            this.refresh();
        });
    }
});

const WEATHER_SECONDS = 1800;
const nowSeconds = () => GLib.get_real_time() / GLib.USEC_PER_SEC;
const degrees = value => value === null ? '–' : `${Math.round(value)}°`;

export const Weather = GObject.registerClass(
class BancadaWeather extends Widget {
    _init(config, desktop) {
        super._init(config, desktop, 300);
        this._build();
    }

    // Só acessa a internet depois que a pessoa escolhe uma cidade
    _build() {
        this._data = null;
        this._updated = 0;
        if (!this.config.city) {
            this._message(_('See the weather in your city'), _('Choose City…'));
            return;
        }
        this._message(_('Loading…'));
        if (this.active)
            this.refresh();
    }

    _message(text, action = null) {
        clear(this.body);
        this.body.append(placeholder('weather-few-clouds-symbolic', text, action, () => this.edit()));
    }

    refresh() {
        const {city} = this.config;
        if (!city || nowSeconds() - this._updated < WEATHER_SECONDS)
            return;
        this._updated = nowSeconds();
        weather(city).catch(e => console.warn(e.message)).then(data => {
            if (city !== this.config.city)
                return;
            if (data) {
                this._data = data;
                this._show();
                return;
            }
            // Tenta de novo na próxima atualização, em 5 minutos
            this._updated = 0;
            if (!this._data)
                this._message(_('No connection to the weather service'));
        });
    }

    arrange() {
        this._show();
    }

    _show() {
        const data = this._data;
        if (!data)
            return;
        clear(this.body);
        const {city} = this.config;
        const place = label(city.name, 'heading');
        const temperature = label(degrees(data.temperature), 'clock', 'numeric');
        const sky = label(data.sky, 'dimmed');
        for (const w of [place, temperature, sky])
            w.xalign = 0;
        fontSize(temperature, Math.clamp(this.h / 5, 26, 46));
        const text = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, hexpand: true});
        [place, temperature, sky].forEach(w => text.append(w));
        const top = new Gtk.Box({spacing: 8});
        top.append(text);
        top.append(new Gtk.Image({
            icon_name: data.icon, pixel_size: Math.clamp(Math.min(this.w, this.h) / 3, 44, 72),
            valign: Gtk.Align.START,
        }));
        this.body.append(top);

        const forecast = data.forecast.filter(({time}) => time > nowSeconds());
        const zone = GLib.TimeZone.new_identifier(city.tz) ?? GLib.TimeZone.new_local();
        const local = time => GLib.DateTime.new_from_unix_utc(time).to_timezone(zone);
        if (this.h > 140) {
            const hours = new Gtk.Box({homogeneous: true, vexpand: true, valign: Gtk.Align.CENTER});
            for (const hour of forecast.slice(0, Math.max(3, Math.floor(this.w / 56)))) {
                const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 2});
                box.append(label(local(hour.time).format('%-Hh'), 'caption', 'dimmed'));
                box.append(new Gtk.Image({icon_name: hour.icon, pixel_size: 18}));
                box.append(label(degrees(hour.temperature), 'caption', 'numeric'));
                hours.append(box);
            }
            this.body.append(hours);
        }
        const room = Math.floor((this.h - 200) / 30);
        if (room > 0)
            this._days(forecast, local).slice(0, room).forEach(row => this.body.append(row));
        this.tooltip_text = [
            data.sunrise && data.sunset && format(_('Sunrise %s, sunset %s'),
                clockTime(local(data.sunrise)), clockTime(local(data.sunset))),
            data.credit,
        ].filter(Boolean).join('\n');
    }

    _days(forecast, local) {
        const days = new Map();
        for (const {time, temperature, icon} of forecast) {
            const date = local(time);
            const key = date.format('%F');
            const day = days.get(key) ?? {date, low: temperature, high: temperature, icon, gap: 24};
            day.low = Math.min(day.low, temperature);
            day.high = Math.max(day.high, temperature);
            const gap = Math.abs(date.get_hour() - 13);
            if (gap < day.gap)
                Object.assign(day, {gap, icon});
            days.set(key, day);
        }
        return [...days.values()].slice(1).map(({date, low, high, icon}) => {
            const row = new Gtk.Box({spacing: 10});
            const name = label(date.format('%A'));
            name.xalign = 0;
            name.hexpand = true;
            row.append(name);
            row.append(new Gtk.Image({icon_name: icon}));
            row.append(label(degrees(low), 'dimmed', 'numeric'));
            row.append(label(degrees(high), 'numeric'));
            return row;
        });
    }

    edit() {
        pickCity(this.desktop, city => {
            this.config.city = city;
            this.save();
            this._build();
        });
    }
});
