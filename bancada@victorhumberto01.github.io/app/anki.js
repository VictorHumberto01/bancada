// Conversa com o motor do Anki instalado, em um processo que só vive enquanto se estuda
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {ROOT} from './i18n.js';

Gio._promisify(Gio.DataInputStream.prototype, 'read_line_async', 'read_line_finish_utf8');

const APP = 'net.ankiweb.Anki';
const IDLE_S = 120;
const BRIDGE = `${ROOT}/app/anki_bridge.py`;
const exists = path => GLib.file_test(path, GLib.FileTest.EXISTS);

function* children(path) {
    try {
        const found = Gio.File.new_for_path(path).enumerate_children('standard::name', 0, null);
        for (let info = found.next_file(null); info; info = found.next_file(null))
            yield `${path}/${info.get_name()}`;
        found.close(null);
    } catch {
        // Pasta que não existe
    }
}

// Pasta dos dados e as formas de chamar o motor, da mais leve para a mais pesada
function find() {
    const home = GLib.get_home_dir();
    const flatpak = `${home}/.var/app/${APP}/data/Anki2`;
    for (const root of ['/var/lib/flatpak', `${home}/.local/share/flatpak`]) {
        const files = `${root}/app/${APP}/current/active/files`;
        if (!exists(files) || !exists(flatpak))
            continue;
        const commands = [...children(`${files}/lib`)].map(path => `${path}/site-packages`)
            .filter(path => exists(`${path}/anki`))
            .map(path => ['python3', '-I', BRIDGE, flatpak, path]);
        // Se o Python do sistema não servir, usa o do próprio Flatpak
        commands.push(['flatpak', 'run', '--command=python3', '--unshare=network',
            `--filesystem=${ROOT}/app:ro`, '--filesystem=xdg-cache/bancada:create',
            '--filesystem=xdg-data/bancada:create', `--env=XDG_CACHE_HOME=${GLib.get_user_cache_dir()}`,
            `--env=XDG_DATA_HOME=${GLib.get_user_data_dir()}`, APP, '-I', BRIDGE, flatpak]);
        return {base: flatpak, commands};
    }
    const base = `${GLib.get_user_data_dir()}/Anki2`;
    const own = `${GLib.get_user_data_dir()}/AnkiProgramFiles/.venv/bin/python`;
    if (!exists(base))
        return null;
    if (exists(own))
        return {base, commands: [[own, '-I', BRIDGE, base]]};
    return GLib.find_program_in_path('anki') ? {base, commands: [['python3', '-I', BRIDGE, base]]} : null;
}

const anki = find();
export const hasAnki = anki !== null;

let running = null;
let idle = 0;
let last = 0;
const asked = new Map();

async function start() {
    for (const command of anki.commands) {
        const process = Gio.Subprocess.new(command,
            Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
        const output = new Gio.DataInputStream({base_stream: process.get_stdout_pipe()});
        const [line] = await output.read_line_async(GLib.PRIORITY_DEFAULT, null);
        if (line === null)
            continue;
        listen(output);
        return process.get_stdin_pipe();
    }
    throw new Error('Anki');
}

async function listen(output) {
    for (;;) {
        const [line] = await output.read_line_async(GLib.PRIORITY_DEFAULT, null).catch(() => [null]);
        if (line === null)
            break;
        const {number, ...answer} = JSON.parse(line);
        const {done, fail} = asked.get(number);
        asked.delete(number);
        if (answer.error)
            fail(new Error(answer.error));
        else
            done(answer);
    }
    running = null;
    for (const {fail} of asked.values())
        fail(new Error('Anki'));
    asked.clear();
}

function rest() {
    if (idle)
        GLib.source_remove(idle);
    idle = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, IDLE_S, () => {
        idle = 0;
        const input = running;
        running = null;
        // Fechar a entrada encerra o processo
        input?.then(stream => stream.close(null)).catch(() => {});
        return GLib.SOURCE_REMOVE;
    });
}

export async function ask(command, args = {}) {
    rest();
    running ??= start();
    let input;
    try {
        input = await running;
    } catch (e) {
        running = null;
        throw e;
    }
    const number = ++last;
    const answer = new Promise((done, fail) => asked.set(number, {done, fail}));
    input.write_all(new TextEncoder().encode(`${JSON.stringify({number, command, ...args})}\n`), null);
    return answer;
}

// Muda sempre que a coleção é gravada, aqui ou no Anki
export function stamp(profile) {
    return ['collection.anki2', 'collection.anki2-wal'].map(name => {
        try {
            const info = Gio.File.new_for_path(`${anki.base}/${profile}/${name}`)
                .query_info('time::modified,time::modified-usec,standard::size', 0, null);
            return `${info.get_modification_date_time().to_unix_usec()}:${info.get_size()}`;
        } catch {
            return '';
        }
    }).join();
}
