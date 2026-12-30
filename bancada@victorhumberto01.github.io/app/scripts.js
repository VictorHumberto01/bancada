// Scripts do Arquivos (~/.local/share/nautilus/scripts), com as mesmas variáveis
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {DESKTOP} from './files.js';

const ROOT = Gio.File.new_for_path(
    GLib.build_filenamev([GLib.get_user_data_dir(), 'nautilus', 'scripts']));
const MAX_DEPTH = 3;

export function menu(folder = ROOT, depth = 0) {
    const result = new Gio.Menu();
    const entries = [];
    try {
        const list = folder.enumerate_children(
            'standard::name,standard::type,standard::is-hidden,access::can-execute',
            Gio.FileQueryInfoFlags.NONE, null);
        for (let info = list.next_file(null); info; info = list.next_file(null)) {
            if (!info.get_is_hidden())
                entries.push(info);
        }
        list.close(null);
    } catch {
        return result;
    }
    entries.sort((a, b) => a.get_name().localeCompare(b.get_name(), undefined, {numeric: true}));
    for (const info of entries) {
        const file = folder.get_child(info.get_name());
        if (info.get_file_type() === Gio.FileType.DIRECTORY) {
            const inner = depth < MAX_DEPTH ? menu(file, depth + 1) : null;
            if (inner?.get_n_items())
                result.append_submenu(info.get_name(), inner);
        } else if (info.get_attribute_boolean('access::can-execute')) {
            const item = Gio.MenuItem.new(info.get_name(), null);
            item.set_action_and_target_value('desk.script', new GLib.Variant('s', file.get_path()));
            result.append_item(item);
        }
    }
    return result;
}

export function run(path, files) {
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    const lines = values => values.map(v => `${v}\n`).join('');
    launcher.set_cwd(DESKTOP.get_path());
    launcher.setenv('NAUTILUS_SCRIPT_SELECTED_FILE_PATHS',
        lines(files.map(f => f.get_path()).filter(Boolean)), true);
    launcher.setenv('NAUTILUS_SCRIPT_SELECTED_URIS', lines(files.map(f => f.get_uri())), true);
    launcher.setenv('NAUTILUS_SCRIPT_CURRENT_URI', DESKTOP.get_uri(), true);
    launcher.setenv('NAUTILUS_SCRIPT_WINDOW_GEOMETRY', '0x0+0+0', true);
    // Caminhos completos: um nome começando com hífen não vira opção
    launcher.spawnv([path, ...files.map(f => f.get_path()).filter(Boolean)]);
}
