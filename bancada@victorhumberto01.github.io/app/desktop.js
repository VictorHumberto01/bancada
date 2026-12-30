import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Graphene from 'gi://Graphene';
import Gsk from 'gi://Gsk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';
import {_, format, ngettext} from './i18n.js';
import * as Files from './files.js';
import * as Legacy from './legacy.js';
import * as Menus from './menus.js';
import {sort, stack} from './arrange.js';
import {Grid, SIZES} from './grid.js';
import {IconView, StackView} from './icons.js';
import {Screen} from './screen.js';
import {Store} from './store.js';
import {Preview} from './preview.js';
import {SIZES as WIDGET_SIZES, WIDGETS} from './widgets/index.js';

const RELOAD_MS = 150;
// Um download muda a pasta sem parar: depois de alguns avisos seguidos, relê mais devagar
const BUSY_RELOAD_MS = 2000;
const BUSY_AFTER = 5;
const DAY_CHECK_S = 300;
const LOCAL_MIME = 'application/x-bancada-items';

const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export class Desktop {
    constructor(app, settings, areas) {
        this.settings = settings;
        this.store = new Store();
        this.screens = new Map();
        this.selection = new Set();
        this._app = app;
        this._items = [];
        this._views = new Map();
        this._widgets = new Map();
        this._places = new Map();
        this._openStack = null;
        this._reloadId = 0;
        this._drag = null;

        this._preview = new Preview(this);
        Menus.addActions(this);
        this._syncScreens(areas);
        this._watch();
        this.primary.layer.grab_focus();
        this.reload();
    }

    close() {
        for (const {view} of this._widgets.values())
            view.stop();
        this.store.flush();
    }

    // ---- Monitores ----

    setAreas(areas) {
        this._syncScreens(areas);
        this.layout();
    }

    _syncScreens(areas) {
        const keys = new Set(areas.map(a => a.key));
        for (const [key, screen] of this.screens) {
            if (keys.has(key))
                continue;
            for (const [id, view] of this._views) {
                if (view.screen === screen)
                    this._views.delete(id);
            }
            for (const [id, entry] of this._widgets) {
                if (entry.screen === screen) {
                    entry.view.stop();
                    this._widgets.delete(id);
                }
            }
            this.screens.delete(key);
            screen.window.destroy();
        }
        for (const area of areas) {
            const screen = this.screens.get(area.key);
            if (screen)
                screen.area = area;
            else
                this._addScreen(area);
        }
        this.primary = [...this.screens.values()].find(s => s.primary) ??
            this.screens.values().next().value;
        this.current = this.screens.get(this.current?.key) ?? this.primary;
    }

    _addScreen(area) {
        const screen = new Screen(this._app, area);
        this.screens.set(area.key, screen);
        screen.window.insert_action_group('desk', this.actions);
        screen.window.connect('notify::suspended', () => this._activateWidgets());
        this._addGestures(screen);
        this._addDrop(screen);
        screen.window.present();
    }

    // Monitor desligado: o que estava nele aparece no principal
    screenFor(key) {
        return this.screens.get(key) ?? this.primary;
    }

    toast(title) {
        const toast = title instanceof Adw.Toast
            ? title : new Adw.Toast({title, use_markup: false, timeout: 4});
        this.current.toasts.add_toast(toast);
    }

    run(promise) {
        promise.catch(e => {
            console.warn(e.message);
            Gio.DBusError.strip_remote_error?.(e);
            this.toast(e.message);
        });
    }

    // ---- Conteúdo ----

    _watch() {
        this._monitors = [Files.DESKTOP, Gio.File.new_for_uri('trash:///')].flatMap(file => {
            try {
                const monitor = file.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
                monitor.connect('changed', () => this.reload());
                return [monitor];
            } catch (e) {
                console.warn(e.message);
                return [];
            }
        });
        this._volumes = Gio.VolumeMonitor.get();
        for (const signal of ['mount-added', 'mount-removed', 'mount-changed'])
            this._volumes.connect(signal, () => this.reload());
        this.settings.connect('changed', (_s, key) => {
            if (key === 'stacks')
                this._openStack = null;
            if (key !== 'imported' || !this.settings.get_boolean('imported'))
                this.reload();
        });
        Gtk.IconTheme.get_for_display(Gdk.Display.get_default()).connect('changed', () => {
            this._clearViews();
            this.layout();
        });
        // "Hoje" vira "Ontem" à meia-noite
        let day = new Date().getDate();
        GLib.timeout_add_seconds(GLib.PRIORITY_LOW, DAY_CHECK_S, () => {
            if (day !== new Date().getDate()) {
                day = new Date().getDate();
                this.layout();
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    reload() {
        if (this._reloadId)
            return;
        const now = GLib.get_monotonic_time() / 1000;
        this._streak = now - (this._loadedAt ?? -Infinity) < BUSY_RELOAD_MS * 1.5 ? (this._streak ?? 0) + 1 : 0;
        const wait = this._streak > BUSY_AFTER ? BUSY_RELOAD_MS : RELOAD_MS;
        this._reloadId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, wait, () => {
            this._reloadId = 0;
            this._loadedAt = GLib.get_monotonic_time() / 1000;
            this.run(this._load());
            return GLib.SOURCE_REMOVE;
        });
    }

    async _load() {
        const turn = this._turn = (this._turn ?? 0) + 1;
        const [special, files] = await Promise.all([
            Files.listSpecial(this.settings, this._volumes), Files.listDesktop()]);
        if (turn !== this._turn)
            return;
        this._items = [...special, ...files];
        if (!this.settings.get_boolean('imported'))
            this._import(files);
        this.layout();
        if (this._renameNext) {
            const view = this._views.get(this._renameNext);
            this._renameNext = null;
            if (view)
                Menus.rename(this, view);
        }
    }

    _import(files) {
        const home = {id: 'special:home', file: Gio.File.new_for_path(GLib.get_home_dir())};
        const bin = {id: 'special:trash', file: Gio.File.new_for_uri('trash:///')};
        const volumes = this._items.filter(i => i.mount);
        const found = Legacy.detect([...files, home, bin, ...volumes]);
        this.settings.set_boolean('imported', true);
        if (!found)
            return;
        Legacy.applySettings(this.settings, found);
        const screens = [...this.screens.values()];
        for (const screen of screens)
            screen.grid = this._newGrid(screen);
        Legacy.applyPositions(this.store, found, screens, this.primary);
        this.store.save();
        const count = found.points.size;
        this.toast(format(ngettext('Setup of %s imported: %d icon in place',
            'Setup of %s imported: %d icons in place', count), found.name, count));
    }

    // ---- Disposição ----

    get arranged() {
        return this.settings.get_boolean('keep-arranged') ||
            this.settings.get_string('stacks') !== 'none';
    }

    _newGrid({area}) {
        return new Grid(area.width, area.height,
            SIZES[this.settings.get_string('icon-size')], this.settings.get_string('start-corner'));
    }

    get scale() {
        return this.settings.get_int('widget-scale') / 100;
    }

    _newWidgetGrid(screen, scale = this.scale) {
        const {cellWidth, cellHeight} = this._newGrid(screen);
        return new Grid(screen.area.width, screen.area.height,
            {width: cellWidth * scale, height: cellHeight * scale}, this.settings.get_string('start-corner'));
    }

    _visibleItems() {
        const special = this._items.filter(i => i.special);
        const files = this._items.filter(i => !i.special);
        const mode = this.settings.get_string('stacks');
        const order = this.settings.get_string('sort-by');
        if (mode === 'none')
            return [...special, ...sort(files, order)];
        const result = [...special];
        for (const item of stack(files, mode, order)) {
            result.push(item);
            // Uma pilha aberta espalha os arquivos logo depois dela
            if (item.id === this._openStack)
                result.push(...item.children.map(c => ({...c, fromStack: true})));
        }
        return result;
    }

    // Procura lugar perto do ponto pedido; monitor cheio passa para o próximo
    _nearest(screen, cell) {
        const near = screen.grid.nearest(cell[0], cell[1]);
        return near ? [screen, near] : this._first(false);
    }

    _first(opposite) {
        for (const screen of new Set([this.primary, ...this.screens.values()])) {
            const cell = screen.grid.first(opposite);
            if (cell)
                return [screen, cell];
        }
        return null;
    }

    layout() {
        const size = SIZES[this.settings.get_string('icon-size')];
        const dark = this.settings.get_boolean('dark-text');
        for (const screen of this.screens.values()) {
            screen.grid = this._newGrid(screen);
            screen.widgetGrid = this._newWidgetGrid(screen);
            if (dark)
                screen.window.add_css_class('dark-text');
            else
                screen.window.remove_css_class('dark-text');
        }
        this._rescale();
        this._layoutWidgets();
        if (this._checkRoom) {
            this._checkRoom = false;
            const left = [...this._widgets.values()].filter(e => !e.view.visible).length;
            if (left) {
                this.toast(format(ngettext('%d widget does not fit at this scale',
                    '%d widgets do not fit at this scale', left), left));
            }
        }

        let items = this._visibleItems();
        const free = [...this.screens.values()].reduce((sum, s) => sum + s.grid.free, 0);
        if (items.length > free) {
            const kept = Math.max(0, free - 1);
            const left = items.length - kept;
            items = items.slice(0, kept);
            if (free > 0) {
                items.push({
                    id: 'more', name: format(ngettext('%d more', '%d more', left), left),
                    file: Files.DESKTOP, gicon: new Gio.ThemedIcon({name: 'user-desktop'}),
                    isDir: true, special: true, isMore: true, kind: 'special',
                });
            }
        }

        const cells = new Map();
        const place = (item, [screen, cell]) => {
            screen.grid.take(...cell);
            cells.set(item.id, [screen, cell]);
        };
        if (!this.arranged) {
            const saved = items.filter(i => this.store.positions.has(i.id));
            const moved = saved.filter(item => {
                const [col, row, key] = this.store.positions.get(item.id);
                const screen = this.screens.get(key ?? this.primary.key);
                if (!screen?.grid.fits(col, row))
                    return true;
                place(item, [screen, [col, row]]);
                return false;
            });
            // A posição original continua salva: volta quando houver espaço
            for (const item of moved) {
                const cell = this.store.positions.get(item.id);
                place(item, this._nearest(this.screenFor(cell[2]), cell));
            }
        }
        for (const item of items) {
            if (cells.has(item.id))
                continue;
            const found = this._first(!!item.mount);
            place(item, found);
            if (!this.arranged && !item.isMore) {
                this.store.positions.set(item.id, found[0].mark(found[1]));
                this.store.save();
            }
        }

        const present = new Set(items.map(i => i.id));
        for (const [id, view] of this._views) {
            if (!present.has(id)) {
                view.screen.layer.remove(view);
                this._views.delete(id);
                this.selection.delete(id);
            }
        }
        for (const item of items)
            this._putIcon(item, ...cells.get(item.id), size);
    }

    _clearViews() {
        for (const view of this._views.values())
            view.screen.layer.remove(view);
        this._views.clear();
    }

    _putIcon(item, screen, cell, size) {
        const look = child => [child.id, child.name, child.modified, child.gicon?.to_string(), child.isLink];
        const signature = JSON.stringify([look(item), size.icon, item.children?.map(look)]);
        let view = this._views.get(item.id);
        const [x, y] = screen.grid.point(...cell);
        // Reaproveita o ícone para não decodificar a miniatura de novo
        if (view?.signature !== signature) {
            if (view)
                view.screen.layer.remove(view);
            view = item.isStack ? new StackView(item, size.icon) : new IconView(item, size.icon);
            view.signature = signature;
            if (item.fromStack)
                view.add_css_class('appear');
            if (!item.isStack && !item.isMore)
                this._addDrag(view);
            screen.layer.put(view, x, y);
            this._views.set(item.id, view);
        } else if (view.screen === screen) {
            screen.layer.move(view, x, y);
        } else {
            view.screen.layer.remove(view);
            screen.layer.put(view, x, y);
        }
        view.screen = screen;
        const w = Math.floor(screen.grid.cellWidth) - 4;
        const h = Math.floor(screen.grid.cellHeight) - 4;
        view.set_size_request(w, h);
        view.item = item;
        view.cell = cell;
        view.rect = {x: x + 2, y: y + 2, w, h};
        view.selected = this.selection.has(item.id);
        if (item.isStack)
            view.open = item.id === this._openStack;
    }

    // ---- Widgets ----

    // O tamanho é guardado em pixels, para sobreviver à troca do tamanho dos ícones
    // e em escala 100%, para que a escala mude só o desenho
    _span({type, w, h}, {grid, widgetGrid}) {
        const kind = WIDGETS()[type];
        return [
            Math.min(widgetGrid.cols, Math.ceil((w ?? kind.width) / grid.cellWidth)),
            Math.min(widgetGrid.rows, Math.ceil((h ?? kind.height) / grid.cellHeight)),
        ];
    }

    // Escala nova: cada widget mantém a distância até a borda mais próxima
    _rescale() {
        const percent = this.settings.get_int('widget-scale');
        const old = this.store.widgetScale;
        if (percent === old)
            return;
        for (const config of this.store.widgets) {
            if (!WIDGETS()[config.type])
                continue;
            // Voltando a uma escala já usada, cada um volta ao lugar que tinha nela
            const places = this._places.get(config.id) ?? new Map();
            this._places.set(config.id, places.set(old, [config.col, config.row]));
            if (places.has(percent)) {
                [config.col, config.row] = places.get(percent);
                continue;
            }
            const screen = this.screenFor(config.screen);
            const from = this._newWidgetGrid(screen, old / 100);
            const to = screen.widgetGrid;
            const [w, h] = this._span(config, screen);
            const anchor = (at, size, before, after) =>
                Math.clamp(at + size / 2 > before / 2 ? after - before + at : at, 0, Math.max(0, after - size));
            config.col = anchor(config.col, w, from.cols, to.cols);
            config.row = anchor(config.row, h, from.rows, to.rows);
        }
        this.store.widgetScale = percent;
        this.store.save();
        this._checkRoom = true;
    }

    _putWidget({view, screen}, x, y) {
        const {scale} = this;
        screen.layer.set_child_transform(view, new Gsk.Transform()
            .translate(new Graphene.Point({x, y})).scale(scale, scale));
    }

    resizeWidget(id, size) {
        const config = this.store.widgets.find(c => c.id === id);
        if (!config)
            return false;
        const {w, h} = config;
        const before = this.store.widgets;
        const shown = () => [...this._widgets.values()].filter(e => e.view.visible).length;
        const count = shown();
        [config.w, config.h] = Array.isArray(size) ? size : WIDGET_SIZES[size];
        // Quem mudou de tamanho fica no lugar; os vizinhos é que abrem espaço
        this.store.widgets = [config, ...before.filter(c => c !== config)];
        this.layout();
        if (shown() < count) {
            // Algum vizinho não caberia mais na tela: volta ao que era
            Object.assign(config, {w, h});
            this.store.widgets = before;
            this.layout();
            return false;
        }
        this._places.clear();
        this.store.save();
        return true;
    }

    // Grade só com os widgets do monitor, menos o que estiver sendo movido
    _widgetGrid(screen, except = null) {
        const grid = this._newWidgetGrid(screen);
        for (const {view, screen: on, cell} of this._widgets.values()) {
            if (on === screen && view.visible && view.config !== except)
                grid.take(...cell, ...this._span(view.config, screen));
        }
        return grid;
    }

    _layoutWidgets() {
        for (const [id, {view, screen}] of this._widgets) {
            if (!this.store.widgets.some(w => w.id === id)) {
                view.stop();
                screen.layer.remove(view);
                this._widgets.delete(id);
            }
        }
        for (const config of this.store.widgets) {
            const kind = WIDGETS()[config.type];
            if (!kind)
                continue;
            const screen = this.screenFor(config.screen);
            const grid = screen.widgetGrid;
            const span = this._span(config, screen);
            const cell = grid.fits(config.col, config.row, ...span)
                ? [config.col, config.row] : grid.nearest(config.col, config.row, ...span);
            let entry = this._widgets.get(config.id);
            if (!entry) {
                entry = {view: new kind.type(config, this), screen};
                this._widgets.set(config.id, entry);
                screen.layer.put(entry.view, 0, 0);
                entry.view.active = !screen.window.suspended;
            } else if (entry.screen !== screen) {
                entry.screen.layer.remove(entry.view);
                screen.layer.put(entry.view, 0, 0);
                entry.screen = screen;
            }
            // Tela pequena demais: fica guardado até caber
            entry.view.visible = cell !== null;
            if (!cell)
                continue;
            grid.take(...cell, ...span);
            const [x, y] = grid.point(...cell);
            const [right, bottom] = grid.point(cell[0] + span[0], cell[1] + span[1]);
            // O widget se monta em tamanho normal e só o desenho encolhe
            const width = Math.round((right - x) / this.scale) - 12;
            const height = Math.round((bottom - y) / this.scale) - 12;
            entry.view.set_size_request(width, height);
            entry.view.fit(width, height);
            this._putWidget(entry, x, y);
            screen.grid.takeRect({x: x + 4, y: y + 4, w: right - x - 16, h: bottom - y - 16});
            Object.assign(entry, {x, y, cell, span});
        }
    }

    _activateWidgets() {
        for (const {view, screen} of this._widgets.values())
            view.active = !screen.window.suspended;
    }

    addWidget(type) {
        const screen = this.current;
        const span = this._span({type}, screen);
        // Sem espaço livre: os ícones abrem caminho, os outros widgets não
        const clear = this._widgetGrid(screen);
        for (const view of this._views.values()) {
            if (view.screen === screen)
                clear.takeRect(view.rect);
        }
        const cell = clear.first(true, ...span) ?? this._widgetGrid(screen).first(true, ...span);
        if (!cell) {
            this.toast(_('There is no room for this widget'));
            return;
        }
        const [col, row, key] = screen.mark(cell);
        this.store.widgets.push({id: GLib.uuid_string_random(), type, col, row, screen: key});
        this.store.save();
        this.layout();
    }

    removeWidget(id) {
        this.store.widgets = this.store.widgets.filter(w => w.id !== id);
        this.store.save();
        this.layout();
    }

    // ---- Mouse e teclado ----

    _pick({layer}, x, y) {
        let grip = false;
        for (let w = layer.pick(x, y, Gtk.PickFlags.DEFAULT); w && w !== layer; w = w.get_parent()) {
            grip ||= w.has_css_class('grip');
            if (w.item)
                return {icon: w};
            if (w.config)
                return {widget: this._widgets.get(w.config.id), grip};
        }
        return {};
    }

    select(ids) {
        this.selection = new Set(ids);
        for (const [id, view] of this._views)
            view.selected = this.selection.has(id);
    }

    widgetView(id) {
        return this._widgets.get(id)?.view;
    }

    viewOf(id) {
        return this._views.get(id);
    }

    get selected() {
        return [...this.selection].map(id => this._views.get(id)?.item).filter(Boolean);
    }

    get selectedFiles() {
        return this.selected.filter(i => !i.special && !i.isStack).map(i => i.file);
    }

    toggleStack(id) {
        this._openStack = this._openStack === id ? null : id;
        this.layout();
    }

    openItem(item) {
        if (item.isStack) {
            this.toggleStack(item.id);
        } else if (item.app && !item.trusted) {
            Menus.askTrust(this, item);
        } else {
            try {
                Files.open(item);
            } catch (e) {
                this.toast(e.message);
            }
        }
    }

    get _singleClick() {
        const schema = Gio.SettingsSchemaSource.get_default().lookup('org.gnome.nautilus.preferences', true);
        return schema?.has_key('click-policy') &&
            new Gio.Settings({settings_schema: schema}).get_string('click-policy') === 'single';
    }

    _addGestures(screen) {
        const {layer, band} = screen;
        const click = new Gtk.GestureClick({button: 0});
        click.connect('pressed', (gesture, count, x, y) => {
            const {icon, widget} = this._pick(screen, x, y);
            const button = gesture.get_current_button();
            const state = gesture.get_current_event_state();
            const many = !!(state & (Gdk.ModifierType.CONTROL_MASK | Gdk.ModifierType.SHIFT_MASK));
            this.current = screen;
            if (!widget)
                layer.grab_focus();
            if (button === 3) {
                gesture.set_state(Gtk.EventSequenceState.CLAIMED);
                if (icon && !this.selection.has(icon.item.id))
                    this.select([icon.item.id]);
                else if (!icon)
                    this.select([]);
                if (widget)
                    Menus.forWidget(this, widget.view.config, x, y);
                else if (icon)
                    Menus.forItems(this, icon, x, y);
                else
                    Menus.forDesktop(this, x, y);
                return;
            }
            if (button !== 1 || widget)
                return;
            if (!icon) {
                if (!many)
                    this.select([]);
                return;
            }
            const {id} = icon.item;
            if (many) {
                const ids = new Set(this.selection);
                if (!ids.delete(id))
                    ids.add(id);
                this.select(ids);
            } else if (!this.selection.has(id)) {
                this.select([id]);
            }
            if (count === 2 && !icon.item.isStack && !this._singleClick)
                this.openItem(icon.item);
        });
        click.connect('released', (gesture, count, x, y) => {
            const {icon} = this._pick(screen, x, y);
            const state = gesture.get_current_event_state();
            if (gesture.get_current_button() !== 1 || !icon || count !== 1 ||
                state & (Gdk.ModifierType.CONTROL_MASK | Gdk.ModifierType.SHIFT_MASK))
                return;
            // Soltar sem arrastar reduz a seleção ao ícone clicado
            this.select([icon.item.id]);
            if (icon.item.isStack || this._singleClick)
                this.openItem(icon.item);
        });
        layer.add_controller(click);

        const drag = new Gtk.GestureDrag({button: 1});
        let moving = null;
        let resizing = null;
        let start = null;
        let before = null;
        drag.connect('drag-begin', (gesture, x, y) => {
            const {icon, widget, grip} = this._pick(screen, x, y);
            if (icon) {
                gesture.set_state(Gtk.EventSequenceState.DENIED);
                return;
            }
            start = [x, y];
            moving = grip ? null : widget ?? null;
            resizing = grip ? {...widget} : null;
            this._noRoom = null;
            const many = gesture.get_current_event_state() & Gdk.ModifierType.CONTROL_MASK;
            before = many ? new Set(this.selection) : new Set();
        });
        drag.connect('drag-update', (gesture, dx, dy) => {
            if (!start || Math.hypot(dx, dy) < 6 && !band.visible && !moving?.dragged && !resizing)
                return;
            gesture.set_state(Gtk.EventSequenceState.CLAIMED);
            if (resizing) {
                this._stretch(resizing, dx, dy);
                return;
            }
            if (moving) {
                moving.dragged = true;
                moving.view.add_css_class('dragging');
                this._putWidget(moving, moving.x + dx, moving.y + dy);
                return;
            }
            const rect = {
                x: Math.max(0, Math.min(start[0], start[0] + dx)),
                y: Math.max(0, Math.min(start[1], start[1] + dy)),
                w: Math.abs(dx), h: Math.abs(dy),
            };
            band.visible = true;
            band.get_parent().move(band, rect.x, rect.y);
            band.set_size_request(
                Math.min(rect.w, screen.area.width - rect.x), Math.min(rect.h, screen.area.height - rect.y));
            const hit = [...this._views.values()].filter(v => v.screen === screen && overlaps(v.rect, rect)).map(v => v.item.id);
            this.select([...before, ...hit]);
        });
        const finish = (dx, dy) => {
            band.visible = false;
            band.set_size_request(0, 0);
            if (moving?.dragged) {
                moving.dragged = false;
                moving.view.remove_css_class('dragging');
                this._dropWidget(moving, dx, dy);
            }
            start = moving = resizing = null;
        };
        drag.connect('drag-end', (_g, dx, dy) => finish(dx, dy));
        drag.connect('cancel', () => finish(0, 0));
        layer.add_controller(drag);

        const keys = new Gtk.EventControllerKey();
        keys.connect('key-pressed', (_c, key, _code, state) => this._key(screen, key, state));
        layer.add_controller(keys);
    }

    // Cresce de célula em célula, como no macOS, já mostrando o resultado
    _stretch({view, screen, cell, span}, dx, dy) {
        const {grid, widgetGrid} = screen;
        const kind = WIDGETS()[view.config.type];
        const size = (count, least, most) => Math.clamp(Math.round(count), Math.min(most, Math.ceil(least)), most);
        const cols = size(span[0] + dx / widgetGrid.cellWidth,
            kind.min[0] / grid.cellWidth, widgetGrid.cols - cell[0]);
        const rows = size(span[1] + dy / widgetGrid.cellHeight,
            kind.min[1] / grid.cellHeight, widgetGrid.rows - cell[1]);
        const [w, h] = this._span(view.config, screen);
        const wanted = `${cols}x${rows}`;
        if (cols === w && rows === h || wanted === this._noRoom)
            return;
        [view.config.col, view.config.row] = cell;
        this._noRoom = this.resizeWidget(view.config.id, [
            Math.round((cols - 0.5) * grid.cellWidth), Math.round((rows - 0.5) * grid.cellHeight)])
            ? null : wanted;
    }

    _dropWidget(entry, dx, dy) {
        const {config} = entry.view;
        const {area} = entry.screen;
        // Meio do widget em coordenadas da mesa toda: pode ter ido para outro monitor
        const cx = area.x + entry.x + dx + entry.view.get_width() * this.scale / 2;
        const cy = area.y + entry.y + dy + entry.view.get_height() * this.scale / 2;
        const screen = [...this.screens.values()].find(s => s.contains(cx, cy)) ?? entry.screen;
        const grid = this._widgetGrid(screen, config);
        const cell = grid.nearest(
            Math.round((area.x + entry.x + dx - screen.area.x) / grid.cellWidth),
            Math.round((area.y + entry.y + dy - screen.area.y) / grid.cellHeight),
            ...this._span(config, screen));
        if (cell) {
            [config.col, config.row, config.screen] = screen.mark(cell);
            this._places.clear();
            this.store.save();
        }
        this.layout();
    }

    _key(screen, key, state) {
        // Digitando em um widget de notas
        if (!screen.layer.is_focus())
            return false;
        this.current = screen;
        const ctrl = !!(state & Gdk.ModifierType.CONTROL_MASK);
        const shift = !!(state & Gdk.ModifierType.SHIFT_MASK);
        const run = name => {
            this.actions.activate_action(name, null);
            return true;
        };
        const arrows = {
            [Gdk.KEY_Left]: [-1, 0], [Gdk.KEY_Right]: [1, 0],
            [Gdk.KEY_Up]: [0, -1], [Gdk.KEY_Down]: [0, 1],
        };
        if (ctrl) {
            switch (Gdk.keyval_to_lower(key)) {
            case Gdk.KEY_a:
                this.select(this._views.keys());
                return true;
            case Gdk.KEY_c: return run('copy');
            case Gdk.KEY_x: return run('cut');
            case Gdk.KEY_v: return run('paste');
            case Gdk.KEY_z: return run('undo');
            case Gdk.KEY_n: return shift && run('new-folder');
            }
            return false;
        }
        if (arrows[key]) {
            this.moveSelection(...arrows[key]);
            return true;
        }
        switch (key) {
        case Gdk.KEY_Return:
        case Gdk.KEY_KP_Enter: return run('open');
        case Gdk.KEY_F2: return run('rename');
        case Gdk.KEY_Delete: return run('trash');
        case Gdk.KEY_space:
            this._preview.toggle(this._views.get([...this.selection].at(-1))?.item);
            return true;
        case Gdk.KEY_F5: this.reload(); return true;
        case Gdk.KEY_Escape:
            this.select([]);
            if (this._openStack)
                this.toggleStack(this._openStack);
            return true;
        case Gdk.KEY_Menu: {
            const view = this._views.get([...this.selection][0]);
            if (view)
                this.current = view.screen;
            if (view)
                Menus.forItems(this, view, view.rect.x + view.rect.w / 2, view.rect.y + view.rect.h / 2);
            else
                Menus.forDesktop(this, screen.area.width / 2, screen.area.height / 2);
            return true;
        }
        }
        return false;
    }

    moveSelection(dx, dy) {
        const from = this._views.get([...this.selection].at(-1));
        const views = [...this._views.values()].filter(v => v.screen === (from?.screen ?? this.current));
        let best = null;
        let distance = Infinity;
        for (const view of views) {
            const col = view.cell[0] - (from?.cell[0] ?? -1);
            const row = view.cell[1] - (from?.cell[1] ?? -1);
            const along = col * dx + row * dy;
            const d = Math.abs(along) + 3 * Math.abs(col * dy + row * dx);
            if (view !== from && (!from || along > 0) && d < distance) {
                best = view;
                distance = d;
            }
        }
        if (best)
            this.select([best.item.id]);
        return best?.item ?? null;
    }

    // ---- Arrastar e soltar ----

    _addDrag(view) {
        const source = new Gtk.DragSource({
            actions: Gdk.DragAction.COPY | Gdk.DragAction.MOVE,
        });
        source.connect('prepare', () => {
            if (!this.selection.has(view.item.id))
                this.select([view.item.id]);
            this._drag = {view, items: this.selected.filter(i => !i.isStack && !i.isMore)};
            const providers = [Gdk.ContentProvider.new_for_bytes(LOCAL_MIME, new GLib.Bytes([1]))];
            // Pasta pessoal, lixeira e discos só mudam de lugar
            const files = this.selectedFiles;
            if (files.length)
                providers.push(Gdk.ContentProvider.new_for_value(Gdk.FileList.new_from_array(files)));
            return Gdk.ContentProvider.new_union(providers);
        });
        source.connect('drag-begin', s => {
            s.set_icon(new Gtk.WidgetPaintable({widget: view}).get_current_image(),
                view.rect.w / 2, view.rect.h / 3);
        });
        source.connect('drag-end', () => (this._drag = null));
        view.add_controller(source);
    }

    _target(screen, x, y) {
        const {icon, widget} = this._pick(screen, x, y);
        // O widget de pasta recebe arquivos como se fosse a própria pasta
        if (widget?.view.folder)
            return {view: widget.view, item: {file: widget.view.folder, isDir: true}};
        if (!icon || icon.item.isStack || icon.item.isMore || this._drag?.items.some(i => i.id === icon.item.id))
            return null;
        return icon.item.isDir || icon.item.app && icon.item.trusted
            ? {view: icon, item: icon.item} : null;
    }

    _addDrop(screen) {
        const formats = Gdk.ContentFormats.new([LOCAL_MIME, 'text/uri-list'])
            .union(Gdk.ContentFormats.new_for_gtype(Gdk.FileList.$gtype));
        const drop = new Gtk.DropTargetAsync({
            formats,
            actions: Gdk.DragAction.COPY | Gdk.DragAction.MOVE,
        });
        let lit = null;
        const light = view => {
            if (view === lit)
                return;
            lit?.remove_css_class('target');
            view?.add_css_class('target');
            lit = view;
        };
        const over = (_t, d, x, y) => {
            light(this._target(screen, x, y)?.view ?? null);
            return d.actions & Gdk.DragAction.MOVE || Gdk.DragAction.COPY;
        };
        drop.connect('drag-enter', over);
        drop.connect('drag-motion', over);
        drop.connect('drag-leave', () => light(null));
        drop.connect('drop', (_t, d, x, y) => {
            light(null);
            this.current = screen;
            const target = this._target(screen, x, y)?.item ?? null;
            const mayMove = !!(d.actions & Gdk.DragAction.MOVE);
            // Quem move é o Arquivos: a origem nunca deve apagar por conta própria
            const done = d.actions & Gdk.DragAction.COPY || Gdk.DragAction.MOVE;
            if (this._drag) {
                const {items, view} = this._drag;
                const files = items.filter(i => !i.special).map(i => i.file);
                d.finish(done);
                if (!target)
                    this._reposition(items, view, screen, screen.grid.cellAt(x, y));
                else if (files.length)
                    this.run(this._dropOn(files, target, mayMove));
                return true;
            }
            d.read_value_async(Gdk.FileList.$gtype, GLib.PRIORITY_DEFAULT, null, (_d, res) => {
                try {
                    const files = d.read_value_finish(res).get_files();
                    d.finish(done);
                    if (!target)
                        this._reserve(files, screen.mark(screen.grid.cellAt(x, y)));
                    this.run(this._dropOn(files, target, mayMove));
                } catch (e) {
                    d.finish(0);
                    this.toast(e.message);
                }
            });
            return true;
        });
        screen.layer.add_controller(drop);
    }

    async _dropOn(files, target, mayMove) {
        if (target?.isTrash)
            await Files.trash(files);
        else if (target?.app)
            target.app.launch(files, Gdk.Display.get_default().get_app_launch_context());
        else
            await Files.transfer(files, target?.file ?? Files.DESKTOP, mayMove);
    }

    // Guarda o lugar dos arquivos que estão chegando
    _reserve(files, cell) {
        for (const file of files) {
            if (!this._views.has(file.get_basename()))
                this.store.positions.set(file.get_basename(), cell);
        }
        this.store.save();
    }

    _reposition(items, dragged, screen, to) {
        if (this.arranged) {
            this.toast(_('Icons are arranged automatically. Turn off stacks and Keep Arranged to move them.'));
            return;
        }
        const moving = new Set(items.map(i => i.id));
        const grid = this._widgetGrid(screen);
        for (const [id, view] of this._views) {
            if (view.screen === screen && !moving.has(id))
                grid.take(...view.cell);
        }
        for (const item of items) {
            const view = this._views.get(item.id);
            // Mantém o desenho do grupo em volta do ícone arrastado
            const [dx, dy] = view?.screen === dragged.screen
                ? [view.cell[0] - dragged.cell[0], view.cell[1] - dragged.cell[1]] : [0, 0];
            const next = grid.nearest(to[0] + dx, to[1] + dy);
            if (!next)
                break;
            grid.take(...next);
            this.store.positions.set(item.id, screen.mark(next));
        }
        this.store.save();
        this.layout();
    }

    renameNext(id, cell) {
        if (cell)
            this.store.positions.set(id, cell);
        this._renameNext = id;
        this.reload();
    }
}
