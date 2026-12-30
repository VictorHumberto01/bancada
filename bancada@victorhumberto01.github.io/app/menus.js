import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import {_, format, plain} from './i18n.js';
import * as Archives from './archives.js';
import * as Files from './files.js';
import * as Scripts from './scripts.js';
import {CATEGORIES, SIZES, WIDGETS} from './widgets/index.js';

const UUID = 'bancada@victorhumberto01.github.io';
const TERMINALS = [
    ['ptyxis', '--new-window', '-d'], ['kgx', '--working-directory'],
    ['gnome-terminal', '--working-directory'],
];

function spawn(argv) {
    new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE}).spawnv(argv);
}

function terminal() {
    return TERMINALS.find(([name]) => GLib.find_program_in_path(name));
}

function section(menu, entries) {
    const part = new Gio.Menu();
    for (const [label, action] of entries.filter(Boolean)) {
        if (action instanceof Gio.MenuModel)
            part.append_submenu(label, action);
        else
            part.append(label, action);
    }
    if (part.get_n_items())
        menu.append_section(null, part);
}

function popup(desktop, menu, x, y) {
    const popover = Gtk.PopoverMenu.new_from_model(menu);
    popover.has_arrow = false;
    popover.halign = Gtk.Align.START;
    popover.set_parent(desktop.current.layer);
    // Sobe o menu para caber inteiro, em vez de encolher e esconder itens
    // (antes de aparecer, a medida sai uns 10% menor que o tamanho final)
    const [, height] = popover.child.measure(Gtk.Orientation.VERTICAL, -1);
    const top = Math.max(0, Math.min(y, desktop.current.area.height - height * 1.15 - 24));
    popover.pointing_to = new Gdk.Rectangle({x, y: top, width: 1, height: 1});
    // A ação escolhida só roda depois do fechamento
    popover.connect('closed', () => GLib.idle_add(GLib.PRIORITY_LOW, () => {
        popover.unparent();
        return GLib.SOURCE_REMOVE;
    }));
    popover.popup();
}

export function addActions(desktop) {
    const {settings} = desktop;
    const group = new Gio.SimpleActionGroup();
    const add = (name, activate, type = null) => {
        const action = new Gio.SimpleAction({name, parameter_type: type && new GLib.VariantType(type)});
        action.connect('activate', (_a, value) => activate(value?.unpack()));
        group.add_action(action);
    };
    for (const key of ['stacks', 'sort-by', 'keep-arranged', 'widget-scale'])
        group.add_action(settings.create_action(key));

    add('open', () => desktop.selected.forEach(item => desktop.openItem(item)));
    add('open-with', id => {
        const app = Gio.AppInfo.get_all().find(a => a.get_id() === id);
        app?.launch(desktop.selectedFiles, Gdk.Display.get_default().get_app_launch_context());
    }, 's');
    const clip = cut => {
        if (desktop.selectedFiles.length)
            Files.toClipboard(desktop.selectedFiles, cut);
    };
    add('copy', () => clip(false));
    add('cut', () => clip(true));
    add('paste', () => {
        if (Files.clipboardHasFiles())
            desktop.run(Files.paste());
    });
    add('undo', () => desktop.run(Files.undo()));
    add('trash', () => {
        if (desktop.selectedFiles.length)
            desktop.run(Files.trash(desktop.selectedFiles));
    });
    add('empty-trash', () => desktop.run(Files.emptyTrash()));
    add('rename', () => {
        const [item, more] = desktop.selected;
        if (item && !more && !item.special && !item.isStack)
            rename(desktop, desktop.viewOf(item.id));
    });
    add('compress', () => {
        if (desktop.selectedFiles.length)
            Archives.compress(desktop, desktop.selectedFiles);
    });
    add('extract', () => {
        for (const item of desktop.selected.filter(i => !i.special && Archives.canExtract(i)))
            desktop.run(Archives.extract(desktop, item));
    });
    add('script', path => {
        try {
            Scripts.run(path, desktop.selectedFiles);
        } catch (e) {
            desktop.toast(e.message);
        }
    }, 's');
    add('show', () => desktop.run(Files.showInFiles(desktop.selectedFiles)));
    add('properties', () => desktop.run(
        Files.showInFiles(desktop.selected.filter(i => i.file).map(i => i.file), 'ShowItemProperties')));
    add('trust', () => {
        const [item] = desktop.selected;
        if (item)
            askTrust(desktop, item);
    });
    add('eject', () => desktop.run(eject(desktop, desktop.selected[0].mount)));
    add('new-folder', () => desktop.run(Files.newFolder(_('New Folder'))
        .then(file => desktop.renameNext(file.get_basename(), desktop.menuCell))));
    add('template', uri => desktop.run(Files.fromTemplate(Gio.File.new_for_uri(uri))
        .then(file => desktop.renameNext(file.get_basename(), desktop.menuCell))), 's');
    add('add-widget', () => gallery(desktop));
    add('edit-widget', id => desktop.widgetView(id)?.edit(), 's');
    add('resize-widget', value => {
        const [size, id] = value.split(' ');
        if (!desktop.resizeWidget(id, size))
            desktop.toast(_('There is no room for this size'));
    }, 's');
    add('remove-widget', id => desktop.removeWidget(id), 's');
    add('files', () => Files.open({file: Files.DESKTOP}));
    add('terminal', () => spawn([...terminal(), Files.DESKTOP.get_path()]));
    add('background', () => spawn(['gnome-control-center', 'background']));
    add('display', () => spawn(['gnome-control-center', 'display']));
    add('preferences', () => spawn(['gnome-extensions', 'prefs', UUID]));
    desktop.actions = group;
}

async function eject(desktop, mount) {
    const operation = new Gtk.MountOperation({parent: desktop.current.window});
    const verb = mount.can_eject() ? 'eject' : 'unmount';
    await new Promise((resolve, reject) => {
        mount[`${verb}_with_operation`](Gio.MountUnmountFlags.NONE, operation, null, (m, res) => {
            try {
                m[`${verb}_with_operation_finish`](res);
                resolve();
            } catch (e) {
                reject(e);
            }
        });
    });
    desktop.toast(format(verb === 'eject' ? _('%s can be removed') : _('“%s” unmounted'), mount.get_name()));
}

export function forDesktop(desktop, x, y) {
    desktop.menuCell = desktop.current.mark(desktop.current.grid.cellAt(x, y));
    const documents = new Gio.Menu();
    for (const file of Files.templates()) {
        const item = Gio.MenuItem.new(file.get_basename().replace(/\.[^.]+$/, ''), null);
        item.set_action_and_target_value('desk.template', new GLib.Variant('s', file.get_uri()));
        documents.append_item(item);
    }
    const stacks = new Gio.Menu();
    stacks.append(_('Off'), 'desk.stacks::none');
    stacks.append(_('By Kind'), 'desk.stacks::kind');
    stacks.append(_('By Date Modified'), 'desk.stacks::modified');
    const order = new Gio.Menu();
    order.append(_('Name'), 'desk.sort-by::name');
    order.append(_('Date Modified'), 'desk.sort-by::modified');
    order.append(_('Kind'), 'desk.sort-by::kind');
    order.append(_('Size'), 'desk.sort-by::size');

    const scripts = Scripts.menu();
    const menu = new Gio.Menu();
    section(menu, [
        [_('New Folder'), 'desk.new-folder'],
        documents.get_n_items() > 0 && [_('New Document'), documents],
    ]);
    section(menu, [
        Files.clipboardHasFiles() && [_('Paste'), 'desk.paste'],
        [_('Undo'), 'desk.undo'],
    ]);
    section(menu, [
        [_('Stacks'), stacks],
        [_('Sort By'), order],
        [_('Keep Arranged'), 'desk.keep-arranged'],
        [_('Add Widget…'), 'desk.add-widget'],
    ]);
    section(menu, [
        scripts.get_n_items() > 0 && [_('Scripts'), scripts],
        [_('Open in Files'), 'desk.files'],
        terminal() && [_('Open in Terminal'), 'desk.terminal'],
    ]);
    section(menu, [
        [_('Change Background…'), 'desk.background'],
        [_('Display Settings'), 'desk.display'],
        [_('Desktop Settings'), 'desk.preferences'],
    ]);
    popup(desktop, menu, x, y);
}

export function forItems(desktop, view, x, y) {
    const items = desktop.selected;
    const [item] = items;
    const one = items.length === 1;
    const menu = new Gio.Menu();
    if (one && item.isStack) {
        section(menu, [[view.has_css_class('open') ? _('Close Stack') : _('Open Stack'), 'desk.open']]);
        popup(desktop, menu, x, y);
        return;
    }
    const files = items.filter(i => !i.special && !i.isStack);
    const apps = new Gio.Menu();
    if (files.length && files.every(f => f.type === files[0].type) && !files[0].app) {
        for (const app of Gio.AppInfo.get_recommended_for_type(files[0].type).slice(0, 8)) {
            const entry = Gio.MenuItem.new(app.get_name(), null);
            entry.set_action_and_target_value('desk.open-with', new GLib.Variant('s', app.get_id()));
            apps.append_item(entry);
        }
    }
    section(menu, [
        [_('Open'), 'desk.open'],
        apps.get_n_items() > 0 && [_('Open With'), apps],
        one && item.app && !item.trusted && [_('Allow Launching…'), 'desk.trust'],
    ]);
    if (files.length) {
        section(menu, [[_('Cut'), 'desk.cut'], [_('Copy'), 'desk.copy']]);
        section(menu, [
            one && [_('Rename…'), 'desk.rename'],
            [_('Move to Trash'), 'desk.trash'],
        ]);
        const scripts = Scripts.menu();
        section(menu, [
            Archives.canCompress() && [_('Compress…'), 'desk.compress'],
            files.every(Archives.canExtract) && [_('Extract Here'), 'desk.extract'],
            scripts.get_n_items() > 0 && [_('Scripts'), scripts],
        ]);
    }
    section(menu, [
        one && item.isTrash && item.count > 0 && [_('Empty Trash…'), 'desk.empty-trash'],
        one && item.mount && (item.mount.can_eject() || item.mount.can_unmount()) &&
            [item.mount.can_eject() ? _('Eject') : _('Unmount'), 'desk.eject'],
    ]);
    section(menu, [
        files.length > 0 && [_('Show in Files'), 'desk.show'],
        !item.isTrash && [_('Properties'), 'desk.properties'],
    ]);
    popup(desktop, menu, x, y);
}

export function forWidget(desktop, config, x, y) {
    const entry = (label, action, value) => {
        const item = Gio.MenuItem.new(label, null);
        item.set_action_and_target_value(`desk.${action}`, new GLib.Variant('s', value));
        return item;
    };
    const {min} = WIDGETS()[config.type];
    const names = {small: _('Small'), medium: _('Medium'), large: _('Large')};
    const sizes = new Gio.Menu();
    for (const [size, [w, h]] of Object.entries(SIZES)) {
        if (w >= min[0] && h >= min[1])
            sizes.append_item(entry(names[size], 'resize-widget', `${size} ${config.id}`));
    }
    const menu = new Gio.Menu();
    if (sizes.get_n_items())
        menu.append_section(null, sizes);
    const scales = new Gio.Menu();
    for (const percent of [60, 70, 80, 90, 100, 120]) {
        const item = Gio.MenuItem.new(`${percent}%`, null);
        item.set_action_and_target_value('desk.widget-scale', new GLib.Variant('i', percent));
        scales.append_item(item);
    }
    const rest = new Gio.Menu();
    rest.append_submenu(_('Scale of All Widgets'), scales);
    if (desktop.widgetView(config.id)?.edit)
        rest.append_item(entry(_('Edit Widget…'), 'edit-widget', config.id));
    rest.append_item(entry(_('Remove Widget'), 'remove-widget', config.id));
    rest.append(_('Add Widget…'), 'desk.add-widget');
    menu.append_section(null, rest);
    popup(desktop, menu, x, y);
}

export function rename(desktop, view) {
    const {item} = view;
    const old = item.file.get_basename();
    const entry = new Gtk.Entry({text: old, width_chars: 28, activates_default: false});
    const button = new Gtk.Button({label: _('Rename'), css_classes: ['suggested-action']});
    const problem = new Gtk.Label({css_classes: ['error', 'caption'], xalign: 0, visible: false});
    const row = new Gtk.Box({spacing: 6});
    row.append(entry);
    row.append(button);
    const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 6,
        margin_top: 6, margin_bottom: 6, margin_start: 6, margin_end: 6});
    box.append(row);
    box.append(problem);
    const {x, y, w, h} = view.rect;
    const popover = new Gtk.Popover({child: box, pointing_to: new Gdk.Rectangle({x, y, width: w, height: h})});
    popover.set_parent(view.screen.layer);
    popover.connect('closed', () => GLib.idle_add(GLib.PRIORITY_LOW, () => {
        popover.unparent();
        view.screen.layer.grab_focus();
        return GLib.SOURCE_REMOVE;
    }));
    const check = () => {
        const name = entry.text.trim();
        let text = '';
        if (name.includes('/'))
            text = _('Names cannot contain “/”');
        else if (name === '.' || name === '..')
            text = _('This name is not allowed');
        else if (name !== old && name && Files.DESKTOP.get_child(name).query_exists(null))
            text = _('Another item already has this name');
        problem.label = text;
        problem.visible = !!text;
        button.sensitive = !!name && !text;
        return button.sensitive;
    };
    const apply = () => {
        if (!check())
            return;
        const name = entry.text.trim();
        popover.popdown();
        if (name === old)
            return;
        // O ícone continua no mesmo lugar com o nome novo
        const cell = desktop.store.positions.get(old);
        if (cell)
            desktop.store.positions.set(name, cell);
        desktop.store.save();
        desktop.run(Files.rename(item.file, name).then(() => {
            desktop.selection = new Set([name]);
            desktop.reload();
        }));
    };
    entry.connect('changed', check);
    entry.connect('activate', apply);
    button.connect('clicked', apply);
    popover.popup();
    entry.grab_focus();
    const dot = item.isDir ? -1 : old.lastIndexOf('.');
    entry.select_region(0, dot > 0 ? dot : -1);
}

export function askTrust(desktop, item) {
    const dialog = new Adw.AlertDialog({
        heading: _('Allow Launching?'),
        body: format(_('“%s” is an application launcher. It can run any command on this computer, so only allow it if you know where it came from.'),
            item.file.get_basename()),
    });
    dialog.add_response('cancel', _('Cancel'));
    dialog.add_response('allow', _('Allow and Launch'));
    dialog.set_response_appearance('allow', Adw.ResponseAppearance.DESTRUCTIVE);
    dialog.close_response = 'cancel';
    dialog.default_response = 'cancel';
    dialog.connect('response', (_d, response) => {
        if (response !== 'allow')
            return;
        try {
            Files.trust(item);
            Files.open(item);
            desktop.reload();
        } catch (e) {
            desktop.toast(e.message);
        }
    });
    dialog.present(desktop.current.window);
}

function gallery(desktop) {
    const page = new Adw.PreferencesPage();
    const search = new Gtk.SearchEntry({placeholder_text: _('Search widgets'), hexpand: true});
    const groups = [];
    for (const [category, title] of Object.entries(CATEGORIES())) {
        const group = new Adw.PreferencesGroup({title});
        const rows = [];
        for (const [type, kind] of Object.entries(WIDGETS())) {
            if (kind.category !== category)
                continue;
            const row = new Adw.ActionRow({title: kind.name, subtitle: kind.about});
            row.add_prefix(new Gtk.Image({icon_name: kind.icon, css_classes: ['widget-icon'], valign: Gtk.Align.CENTER}));
            const button = new Gtk.Button({
                icon_name: 'list-add-symbolic', valign: Gtk.Align.CENTER, css_classes: ['flat'],
                tooltip_text: format(_('Add %s'), kind.name),
            });
            button.connect('clicked', () => desktop.addWidget(type));
            row.add_suffix(button);
            row.activatable_widget = button;
            group.add(row);
            rows.push([row, plain(`${kind.name} ${kind.about}`)]);
        }
        page.add(group);
        groups.push([group, rows]);
    }
    search.connect('search-changed', () => {
        const text = plain(search.text.trim());
        for (const [group, rows] of groups) {
            for (const [row, words] of rows)
                row.visible = words.includes(text);
            group.visible = rows.some(([row]) => row.visible);
        }
    });
    const view = new Adw.ToolbarView({content: page});
    view.add_top_bar(new Adw.HeaderBar({title_widget: search}));
    const dialog = new Adw.Dialog({
        title: _('Add Widget'), child: view, focus_widget: search, content_width: 440, content_height: 620,
    });
    search.connect('stop-search', () => dialog.close());
    dialog.present(desktop.current.window);
}
