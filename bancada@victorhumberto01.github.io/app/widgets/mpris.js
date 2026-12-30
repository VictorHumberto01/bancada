// Players de música e vídeo que falam MPRIS
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';

const PREFIX = 'org.mpris.MediaPlayer2.';
const PATH = '/org/mpris/MediaPlayer2';
const PLAYER = 'org.mpris.MediaPlayer2.Player';
const PROPERTIES = 'org.freedesktop.DBus.Properties';

const bus = Gio.DBus.session;
const listeners = new Set();
const players = new Map();
let started = false;

const call = (name, iface, method, args = null) => bus.call(name, PATH, iface, method, args,
    null, Gio.DBusCallFlags.NO_AUTO_START, 2000, null);
const changed = () => listeners.forEach(run => run());
const text = value => typeof value === 'string' ? value : '';

class Player {
    constructor(name) {
        this.name = name;
        this.lastPlayed = 0;
        this._data = {};
        this._app = null;
        this._signal = bus.signal_subscribe(name, PROPERTIES, 'PropertiesChanged', PATH, null,
            Gio.DBusSignalFlags.NONE, () => this._load());
        this._load();
        call(name, PROPERTIES, 'Get', new GLib.Variant('(ss)', ['org.mpris.MediaPlayer2', 'DesktopEntry']))
            .then(reply => {
                this._app = GioUnix.DesktopAppInfo.new(`${reply.recursiveUnpack()[0]}.desktop`);
                changed();
            }).catch(() => {});
    }

    // Lê tudo de novo a cada aviso: há players que mandam avisos incompletos
    _load() {
        call(this.name, PROPERTIES, 'GetAll', new GLib.Variant('(s)', [PLAYER])).then(reply => {
            [this._data] = reply.recursiveUnpack();
            if (this.playing)
                this.lastPlayed = GLib.get_monotonic_time();
            changed();
        }).catch(e => console.debug(`${this.name}: ${e.message}`));
    }

    destroy() {
        bus.signal_unsubscribe(this._signal);
    }

    get playing() {
        return this._data.PlaybackStatus === 'Playing';
    }

    get usable() {
        return ['Playing', 'Paused'].includes(this._data.PlaybackStatus);
    }

    get title() {
        return text(this._data.Metadata?.['xesam:title']) || this.appName;
    }

    get artist() {
        const artist = this._data.Metadata?.['xesam:artist'];
        return Array.isArray(artist) ? artist.filter(a => text(a)).join(', ') : text(artist);
    }

    get art() {
        return text(this._data.Metadata?.['mpris:artUrl']);
    }

    get length() {
        return Math.max(0, Number(this._data.Metadata?.['mpris:length'] ?? 0)) || 0;
    }

    get canNext() {
        return !!this._data.CanGoNext;
    }

    get canPrevious() {
        return !!this._data.CanGoPrevious;
    }

    get appName() {
        return this._app?.get_name() ?? this.name.slice(PREFIX.length);
    }

    get icon() {
        return this._app?.get_icon() ?? new Gio.ThemedIcon({name: 'audio-x-generic-symbolic'});
    }

    send(method) {
        call(this.name, PLAYER, method).catch(e => console.debug(e.message));
    }

    async position() {
        const reply = await call(this.name, PROPERTIES, 'Get', new GLib.Variant('(ss)', [PLAYER, 'Position']));
        return Number(reply.recursiveUnpack()[0]) || 0;
    }
}

function start() {
    started = true;
    const add = name => {
        // O playerctld só repete outro player
        if (!players.has(name) && name !== `${PREFIX}playerctld`)
            players.set(name, new Player(name));
    };
    bus.signal_subscribe('org.freedesktop.DBus', 'org.freedesktop.DBus', 'NameOwnerChanged',
        '/org/freedesktop/DBus', PREFIX.slice(0, -1), Gio.DBusSignalFlags.MATCH_ARG0_NAMESPACE,
        (_c, _s, _p, _i, _n, args) => {
            const [name, , owner] = args.deepUnpack();
            if (owner) {
                add(name);
            } else {
                players.get(name)?.destroy();
                players.delete(name);
                changed();
            }
        });
    bus.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'ListNames',
        null, null, Gio.DBusCallFlags.NONE, -1, null).then(reply => {
        const [names] = reply.deepUnpack();
        names.filter(n => n.startsWith(PREFIX)).forEach(add);
    }).catch(e => console.warn(e.message));
}

export function listen(run) {
    if (!started)
        start();
    listeners.add(run);
    return () => listeners.delete(run);
}

export const current = () => [...players.values()].filter(p => p.usable)
    .sort((a, b) => b.playing - a.playing || b.lastPlayed - a.lastPlayed)[0] ?? null;
