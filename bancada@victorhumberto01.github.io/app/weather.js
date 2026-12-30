// Programa curto, aberto só para responder e fechar: assim a libgweather, que
// ocupa uns 20 MB, não fica na memória da área de trabalho.
// Uso: weather.js cities | weather.js now NOME LATITUDE LONGITUDE
import GLib from 'gi://GLib';
import GWeather from 'gi://GWeather?version=4.0';
import {_} from './i18n.js';

const TIMEOUT_S = 25;

function cities() {
    const found = [];
    const {COUNTRY, CITY} = GWeather.LocationLevel;
    const walk = (place, country) => {
        for (let child = place.next_child(null); child; child = place.next_child(child)) {
            const level = child.get_level();
            if (level === CITY && child.has_coords()) {
                const [lat, lon] = child.get_coords();
                found.push({name: child.get_name(), country, lat, lon, tz: child.get_timezone_str()});
            } else if (level < CITY) {
                walk(child, level === COUNTRY ? child.get_name() : country);
            }
        }
    };
    walk(GWeather.Location.get_world(), '');
    return found;
}

// O serviço manda só o ícone: o texto sai dele quando falta a descrição
function skyText(info) {
    const [ok, phenomenon] = info.get_value_conditions();
    if (ok && phenomenon > 0)
        return info.get_conditions();
    const icon = info.get_icon_name() ?? '';
    const {CLEAR, FEW, OVERCAST} = GWeather.Sky;
    for (const [part, sky] of [['clear', CLEAR], ['few', FEW], ['overcast', OVERCAST]]) {
        if (icon.includes(part))
            return GWeather.Sky.to_string(sky);
    }
    return icon.includes('fog') ? _('Fog') : icon.includes('snow') ? _('Snow')
        : icon.includes('storm') ? _('Storm') : icon.includes('showers') ? _('Rain') : '';
}

const value = ([ok, number]) => ok ? number : null;
const temperature = info => value(info.get_value_temp(GWeather.TemperatureUnit.DEFAULT));

function now(name, lat, lon) {
    const loop = new GLib.MainLoop(null, false);
    const {METAR, MET_NO} = GWeather.Provider;
    const info = new GWeather.Info({
        application_id: 'desktop.bancada.Widget',
        contact_info: 'bancada desktop widget',
        enabled_providers: METAR | MET_NO,
    });
    let result = null;
    info.location = GWeather.Location.new_detached(name, null, Number(lat), Number(lon));
    info.connect('updated', () => {
        if (info.is_valid()) {
            result = {
                temperature: temperature(info),
                sky: skyText(info),
                icon: info.get_icon_name(),
                sunrise: value(info.get_value_sunrise()),
                sunset: value(info.get_value_sunset()),
                // A licença dos dados pede o crédito
                credit: info.get_attribution()?.replace(/<[^>]+>/g, '').split('\n')[0],
                forecast: info.get_forecast_list().map(f => ({
                    time: value(f.get_value_update()), temperature: temperature(f), icon: f.get_symbolic_icon_name(),
                })).filter(f => f.time && f.temperature !== null),
            };
        }
        loop.quit();
    });
    info.update();
    GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, TIMEOUT_S, () => {
        loop.quit();
        return GLib.SOURCE_REMOVE;
    });
    loop.run();
    return result;
}

const [mode, ...rest] = ARGV;
print(JSON.stringify(mode === 'cities' ? cities() : now(...rest)));
