// Baterias do computador e dos aparelhos conectados
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {ROOT, _, format} from '../i18n.js';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');

const UPOWER = 'org.freedesktop.UPower';
const BLUEZ = 'org.bluez';
const PROPERTIES = 'org.freedesktop.DBus.Properties';
// Canal com que os fones da Apple e da Beats informam a bateria
const APPLE_SERVICE = '74ec2172-0bad-4d01-8f77-997b2be0722a';
const APPLE_WAIT_S = 150;
const APPLE_FORGET_S = 900;

// Tipos do UPower
const ICONS = {5: 'input-mouse', 6: 'input-keyboard', 8: 'phone', 9: 'multimedia-player', 10: 'tablet',
    12: 'input-gaming', 13: 'input-tablet', 14: 'input-touchpad', 17: 'audio-headset',
    18: 'audio-speakers', 19: 'audio-headphones', 21: 'audio-speakers'};
const BLUEZ_ICONS = {'audio-card': 'audio-speakers'};

const bus = Gio.DBus.system;
const call = async (name, path, iface, method, args = null) =>
    (await bus.call(name, path, iface, method, args, null, Gio.DBusCallFlags.NO_AUTO_START, 3000, null))
        .recursiveUnpack()[0];

async function upower() {
    const paths = await call(UPOWER, '/org/freedesktop/UPower', UPOWER, 'EnumerateDevices');
    const devices = await Promise.all(paths.map(path => call(UPOWER, path, PROPERTIES, 'GetAll',
        new GLib.Variant('(s)', [`${UPOWER}.Device`])).catch(() => null)));
    // Tipo 1 é o carregador
    return devices.filter(d => d && d.Type !== 1 && d.IsPresent && d.Percentage > 0);
}

async function bluetooth() {
    const objects = await call(BLUEZ, '/', 'org.freedesktop.DBus.ObjectManager', 'GetManagedObjects');
    return Object.entries(objects).filter(([, o]) => o[`${BLUEZ}.Device1`]?.Connected)
        .map(([path, o]) => ({path, ...o[`${BLUEZ}.Device1`], battery: o[`${BLUEZ}.Battery1`]?.Percentage}));
}

const apple = new Map();

async function appleParts(address) {
    const now = GLib.get_monotonic_time() / GLib.USEC_PER_SEC;
    const known = apple.get(address);
    if (known && now - known.asked < APPLE_WAIT_S)
        return known.parts;
    // Guardado antes de esperar: dois widgets não perguntam ao fone ao mesmo tempo
    const entry = {asked: now, read: known?.read ?? -APPLE_FORGET_S};
    apple.set(address, entry);
    entry.parts = (async () => {
        try {
            const process = Gio.Subprocess.new(['python3', '-I', `${ROOT}/app/apple_battery.py`, address],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
            const [out, error] = await process.communicate_utf8_async(null, null);
            const parts = JSON.parse(out || '[]');
            if (!parts.length)
                throw new Error(error || 'empty');
            entry.read = now;
            return parts;
        } catch (e) {
            console.debug(`${address}: ${e.message}`);
            // Tenta de novo no próximo minuto
            entry.asked = now - APPLE_WAIT_S;
            return now - entry.read < APPLE_FORGET_S ? await known.parts : [];
        }
    })();
    return entry.parts;
}

// "Powerbeats Pro da Ana" fica inteiro na dica; em inglês o dono vem antes e some do rótulo
const short = name => name.replace(/^.{1,30}?['’]s\s+/, '');

async function headphones(device) {
    const icon = BLUEZ_ICONS[device.Icon] ?? device.Icon ?? 'bluetooth-active';
    const base = {name: short(device.Alias), icon, hint: device.Alias};
    if (device.battery !== undefined)
        return [{...base, percent: device.battery, charging: false}];
    const parts = device.UUIDs?.includes(APPLE_SERVICE) ? await appleParts(device.Address) : [];
    if (!parts.length)
        return [{...base, percent: null, hint: format(_('%s does not report its battery'), device.Alias)}];
    const names = {single: device.Alias, left: _('Left'), right: _('Right'), case: _('Case')};
    const buds = parts.filter(p => p.part !== 'case');
    const box = parts.find(p => p.part === 'case');
    const hint = [device.Alias, ...parts.filter(p => p.part !== 'single')
        .map(p => `${names[p.part]}: ${p.percent}%${p.charging ? ' ⚡' : ''}`)].join('\n');
    const result = [];
    // Dos dois lados, vale o que acaba primeiro
    if (buds.length) {
        result.push({...base, hint, percent: Math.min(...buds.map(p => p.percent)),
            charging: buds.every(p => p.charging)});
    }
    if (box)
        result.push({...base, hint, name: names.case, icon: 'battery', percent: box.percent, charging: box.charging});
    return result;
}

export async function batteries() {
    const [power, radio] = await Promise.all([upower().catch(() => []), bluetooth().catch(() => [])]);
    const known = d => power.some(p => p.NativePath === d.path ||
        `${p.Serial} ${p.NativePath}`.toUpperCase().includes(d.Address.toUpperCase()));
    const own = power.map(d => ({
        name: d.PowerSupply ? _('Computer') : short(d.Model || _('Device')),
        icon: ICONS[d.Type] ?? (d.PowerSupply ? 'computer' : 'battery'),
        hint: d.PowerSupply ? _('Computer') : d.Model || _('Device'),
        percent: d.Percentage,
        // Estado 1 é carregando
        charging: d.State === 1,
        first: d.PowerSupply,
    }));
    const others = (await Promise.all(radio.filter(d => !known(d)).map(headphones))).flat();
    return [...own.sort((a, b) => !!b.first - !!a.first), ...others]
        .sort((a, b) => (a.percent === null) - (b.percent === null));
}

// Avisa quando algo conecta, desconecta ou muda de carga
export function watch(run) {
    const listen = (name, iface, signal, arg, wanted) => bus.signal_subscribe(name, iface, signal, null, arg,
        Gio.DBusSignalFlags.NONE, (_c, _s, _p, _i, _n, args) => {
            const changed = wanted ? Object.keys(args.recursiveUnpack()[1]) : null;
            if (!changed || wanted.some(key => changed.includes(key)))
                run();
        });
    const ids = [
        listen(UPOWER, UPOWER, 'DeviceAdded', null),
        listen(UPOWER, UPOWER, 'DeviceRemoved', null),
        listen(UPOWER, PROPERTIES, 'PropertiesChanged', `${UPOWER}.Device`, ['Percentage', 'State', 'IsPresent']),
        listen(BLUEZ, PROPERTIES, 'PropertiesChanged', `${BLUEZ}.Device1`, ['Connected', 'ServicesResolved']),
        listen(BLUEZ, PROPERTIES, 'PropertiesChanged', `${BLUEZ}.Battery1`, ['Percentage']),
    ];
    return () => ids.splice(0).forEach(id => bus.signal_unsubscribe(id));
}
