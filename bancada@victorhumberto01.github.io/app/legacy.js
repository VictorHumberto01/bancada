// Lê o que outras extensões de ícones deixaram: as configurações ficam no dconf
// e a posição de cada ícone, nos metadados do próprio arquivo. Nada é apagado,
// então dá para voltar para a extensão antiga.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {LEGACY} from '../legacyList.js';

const POSITIONS = ['metadata::nautilus-icon-position2', 'metadata::nautilus-icon-position'];
const SORTS = {
    NAME: 'name', DESCENDINGNAME: 'name', MODIFIEDTIME: 'modified', KIND: 'kind', SIZE: 'size',
};

function readDconf(path) {
    const values = {};
    try {
        const [, output] = GLib.spawn_command_line_sync(`dconf dump ${path}`);
        if (output.length === 0)
            return values;
        const file = new GLib.KeyFile();
        file.load_from_bytes(new GLib.Bytes(output), GLib.KeyFileFlags.NONE);
        for (const name of file.get_keys('/')[0])
            values[name] = GLib.Variant.parse(null, file.get_value('/', name), null, null).recursiveUnpack();
    } catch (e) {
        console.warn(`${path}: ${e.message}`);
    }
    return values;
}

function savedPoint(file) {
    try {
        const info = file.query_info(POSITIONS.join(','), Gio.FileQueryInfoFlags.NONE, null);
        for (const attribute of POSITIONS) {
            const [x, y] = (info.get_attribute_string(attribute) ?? '').split(',').map(parseFloat);
            if (Number.isFinite(x) && Number.isFinite(y))
                // Só o atributo mais novo é relativo ao monitor principal
                return [x, y, attribute === POSITIONS[0]];
        }
    } catch {
        // Local sem metadados
    }
    return null;
}

// Devolve null quando não há nenhum vestígio de outra extensão.
export function detect(items) {
    const points = new Map();
    for (const item of items) {
        const point = savedPoint(item.file);
        if (point)
            points.set(item.id, point);
    }
    const listed = new Gio.Settings({schema_id: 'org.gnome.shell'});
    const known = [
        ...listed.get_strv('enabled-extensions'),
        ...listed.get_strv('disabled-extensions'),
    ];
    const candidates = LEGACY.map(([uuid, name, path]) =>
        ({name, values: readDconf(path), known: known.includes(uuid)}));
    const found = candidates.find(c => c.known && Object.keys(c.values).length) ??
        candidates.find(c => Object.keys(c.values).length) ?? candidates.find(c => c.known);
    if (!found && points.size === 0)
        return null;
    return {name: found?.name ?? 'Desktop Icons', values: found?.values ?? {}, points};
}

export function applySettings(settings, {values}) {
    // Chave ausente quer dizer que a pessoa usava o padrão da outra extensão
    const size = values['icon-size'] ?? 'standard';
    settings.set_string('icon-size', size === 'tiny' ? 'small' : size);
    settings.set_string('start-corner', values['start-corner'] ?? 'top-left');
    settings.set_boolean('show-home', values['show-home'] ?? true);
    settings.set_boolean('show-trash', values['show-trash'] ?? true);
    settings.set_boolean('show-volumes', values['show-volumes'] ?? true);
    settings.set_boolean('show-network', values['show-network-volumes'] ?? false);
    settings.set_boolean('dark-text', values['dark-text-in-labels'] ?? false);
    settings.set_boolean('keep-arranged', values['keep-arranged'] ?? false);
    settings.set_string('sort-by', SORTS[values['arrangeorder']] ?? 'name');
    settings.set_string('stacks', values['keep-stacked'] ? 'kind' : 'none');
}

// As posições antigas são pontos na mesa toda, somando os monitores
export function applyPositions(store, {points}, screens, primary) {
    const {monitorX = 0, monitorY = 0} = primary.area;
    for (const [id, [x, y, relative]] of points) {
        const gx = relative ? x + monitorX : x;
        const gy = relative ? y + monitorY : y;
        const screen = screens.find(s => s.contains(gx, gy)) ?? primary;
        // Empate na mesma célula: o segundo fica de vez na livre mais próxima
        const cell = screen.grid.nearest(
            ...screen.grid.cellAt(gx - screen.area.x, gy - screen.area.y));
        if (!cell)
            continue;
        screen.grid.take(...cell);
        store.positions.set(id, screen.mark(cell));
    }
}
