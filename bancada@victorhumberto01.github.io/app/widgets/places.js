import GIRepository from 'gi://GIRepository?version=3.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {ROOT} from '../i18n.js';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');

// Sem a libgweather, o clima e a busca de cidades somem
export const hasWeather = GIRepository.Repository.dup_default()
    .enumerate_versions('GWeather').includes('4.0');

async function ask(...args) {
    const process = Gio.Subprocess.new(['gjs', '-m', `${ROOT}/app/weather.js`, ...args],
        Gio.SubprocessFlags.STDOUT_PIPE);
    const [out] = await process.communicate_utf8_async(null, null);
    return JSON.parse(out || 'null');
}

export const cities = async () => hasWeather ? await ask('cities') ?? [] : [];
export const weather = ({name, lat, lon}) => ask('now', name, `${lat}`, `${lon}`);

// O fuso do sistema diz se estamos no hemisfério sul, onde a Lua aparece invertida
export function isSouth() {
    try {
        const zone = GLib.TimeZone.new_local().get_identifier();
        const [, bytes] = GLib.file_get_contents('/usr/share/zoneinfo/zone.tab');
        const line = new TextDecoder().decode(bytes).split('\n')
            .find(l => l.split('\t')[2] === zone);
        return line?.split('\t')[1].startsWith('-') ?? false;
    } catch {
        return false;
    }
}
