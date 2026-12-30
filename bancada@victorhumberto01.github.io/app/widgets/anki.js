import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Gsk from 'gi://Gsk?version=4.0';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';
import {_, format, ngettext, plain} from '../i18n.js';
import {Widget, fontSize, heading, iconButton, label, placeholder} from './base.js';
import {picture} from './media.js';
import * as Anki from '../anki.js';

const REFRESH_SECONDS = 300;
const RATINGS = () => [['again', _('Again'), 'error'], ['hard', _('Hard'), 'warning'],
    ['good', _('Good'), 'success'], ['easy', _('Easy'), 'accent']];
// As mesmas cores do Anki
const MASKS = {active: [1, 0.56, 0.56], inactive: [1, 0.92, 0.64]};
const COUNTS = ['accent', 'error', 'success'];

// O Anki responde “<10m” ou “1.2mo”; aqui vira a unidade no idioma do sistema
function wait(text) {
    const units = {s: _('%s s'), m: _('%s min'), h: _('%s h'), d: _('%s d'), mo: _('%s mo'), y: _('%s y')};
    const [, less, number, unit] = text.replace(/[\u2066-\u2069]/g, '').match(/^(<?)([\d.]+)\s*(\w+)$/) ?? [];
    return units[unit] ? less + format(units[unit], Number(number).toLocaleString()) : text;
}

// Imagem de um card, com as máscaras da oclusão desenhadas por cima
const Figure = GObject.registerClass(
class BancadaFigure extends Gtk.Widget {
    _init(texture, block, width, height) {
        super._init({halign: Gtk.Align.CENTER, valign: Gtk.Align.CENTER, overflow: Gtk.Overflow.HIDDEN,
            css_classes: ['figure']});
        this._texture = texture;
        this._masks = block.masks ?? [];
        const scale = Math.min(width / texture.width, height / texture.height, 2);
        this._w = Math.max(1, Math.round(texture.width * scale));
        this._h = Math.max(1, Math.round(texture.height * scale));
        this.revealed = false;
    }

    vfunc_measure(orientation) {
        const size = orientation === Gtk.Orientation.HORIZONTAL ? this._w : this._h;
        return [size, size, -1, -1];
    }

    vfunc_snapshot(snapshot) {
        const area = new Graphene.Rect();
        area.init(0, 0, this.get_width(), this.get_height());
        snapshot.append_scaled_texture(this._texture, Gsk.ScalingFilter.TRILINEAR, area);
        if (!this._masks.length)
            return;
        const cr = snapshot.append_cairo(area);
        for (const mask of this._masks) {
            if (!this.revealed || mask.state === 'highlight')
                this._cover(cr, mask, this.get_width(), this.get_height());
        }
        cr.$dispose();
    }

    _cover(cr, {shape, state, x, y, w, h, rx, ry, angle, points, text}, width, height) {
        cr.save();
        cr.translate(x * width, y * height);
        cr.rotate(angle * Math.PI / 180);
        cr.newPath();
        if (shape === 'ellipse') {
            cr.save();
            cr.translate(rx * width, ry * height);
            cr.scale(Math.max(rx * width, 1), Math.max(ry * height, 1));
            cr.arc(0, 0, 1, 0, 2 * Math.PI);
            cr.restore();
        } else if (shape === 'polygon') {
            // Os pontos são absolutos na imagem, não relativos à máscara
            cr.translate(-x * width, -y * height);
            points.forEach(([px, py]) => cr.lineTo(px * width, py * height));
            cr.closePath();
        } else if (shape === 'text') {
            cr.setSourceRGB(1, 1, 1);
            cr.setFontSize(Math.max(10, height / 22));
            const {width: long, height: tall} = cr.textExtents(text);
            cr.rectangle(0, 0, long + 6, tall + 6);
            cr.fill();
            cr.setSourceRGB(0, 0, 0);
            cr.moveTo(3, tall + 3);
            cr.showText(text);
            cr.restore();
            return;
        } else {
            cr.rectangle(0, 0, w * width, h * height);
        }
        if (state !== 'highlight') {
            cr.setSourceRGB(...MASKS[state]);
            cr.fillPreserve();
        }
        cr.setSourceRGBA(...state === 'highlight' ? [0.88, 0.11, 0.14, 1] : [0.13, 0.13, 0.13, 1]);
        cr.setLineWidth(state === 'highlight' ? 2 : 1);
        cr.stroke();
        cr.restore();
    }
});

export const AnkiDeck = GObject.registerClass(
class BancadaAnkiDeck extends Widget {
    _init(config, desktop) {
        super._init(config, desktop, REFRESH_SECONDS);
        this._counts = COUNTS.map(style => label('', style, 'numeric', 'caption-heading'));
        this._masks = iconButton('view-reveal-symbolic', _('Show the hidden labels'), () => this._reveal(), 'flat', 'small');
        this._waiting = new Gtk.Image({icon_name: 'document-open-recent-symbolic', css_classes: ['dimmed']});
        this._head = heading('', this._waiting, ...this._counts, this._masks);
        this._place = new Adw.Bin({vexpand: true});
        this.body.append(this._head);
        this.body.append(this._place);
        this._figures = [];
        this._back = false;

        const keys = new Gtk.EventControllerKey();
        keys.connect('key-pressed', (_c, key) => {
            const n = key >= Gdk.KEY_KP_1 && key <= Gdk.KEY_KP_4 ? key - Gdk.KEY_KP_1 : key - Gdk.KEY_1;
            if (!this._back || !this._data?.card || !RATINGS()[n])
                return Gdk.EVENT_PROPAGATE;
            this._answer(RATINGS()[n][0]);
            return Gdk.EVENT_STOP;
        });
        this.add_controller(keys);
        this._message('content-loading-symbolic', _('Loading…'));
        this._choose();
    }

    _choose() {
        const {config} = this;
        this._head.title.label = config.path?.at(-1) ?? 'Anki';
        this._head.title.tooltip_text = config.path?.join(' › ') ?? '';
        if (!config.deck)
            this._message('accessories-dictionary-symbolic', _('Study a deck from Anki here'), _('Choose Deck…'), () => this.edit());
    }

    _message(icon, text, action, run) {
        this._data = null;
        this._figures = [];
        this._masks.visible = false;
        this._waiting.visible = false;
        this._counts.forEach(c => (c.visible = false));
        this._place.child = placeholder(icon, text, action, run);
    }

    // Só pergunta de novo se a coleção mudou, se virou o dia ou se um card de minutos pode ter voltado
    refresh() {
        const {deck, profile} = this.config;
        if (!deck || this._busy || this._data?.card && this._back)
            return;
        const same = this._data && this._stamp === Anki.stamp(profile) &&
            Date.now() / 1000 < this._data.until;
        if (!same || !this._data.card && this._data.counts[1] > 0)
            this._ask('next');
    }

    _ask(command, args = {}) {
        const {profile, deck} = this.config;
        const focused = !!this.get_focus_child();
        this._busy = true;
        return Anki.ask(command, {profile, deck, ...args}).then(async data => {
            if (deck !== this.config.deck)
                return;
            this._stamp = Anki.stamp(profile);
            if (data.missing) {
                this._message('accessories-dictionary-symbolic', _('This deck is no longer in Anki'), _('Choose Deck…'), () => this.edit());
                return;
            }
            this._data = data;
            this._counts.forEach((c, i) => {
                c.label = `${data.counts[i]}`;
                c.visible = true;
            });
            this._waiting.visible = data.waiting > 0;
            this._waiting.tooltip_text = format(ngettext('%d answer will be saved when you close Anki',
                '%d answers will be saved when you close Anki', data.waiting), data.waiting);
            this._since = GLib.get_monotonic_time();
            await this._show(false, focused);
        }).catch(e => {
            console.warn(`Anki: ${e.message}`);
            this._message('dialog-warning-symbolic', _('Could not read the Anki collection'), _('Try Again'), () => this._ask('next'));
        }).finally(() => {
            this._busy = false;
        });
    }

    async _show(back, focus) {
        const data = this._data;
        this._back = back;
        if (!data.card) {
            this._message('emblem-ok-symbolic', _('All reviewed for today!'));
            this._data = data;
            return;
        }
        const turn = this._turn = (this._turn ?? 0) + 1;
        const narrow = this.w < 270;
        const height = this.h - (back && narrow ? 112 : 84);
        const blocks = back ? data.card.back : data.card.front;
        // Imagem acompanhada de texto não ocupa tudo: o resto fica à vista
        const part = blocks.filter(b => b.text || b.image).length > 1 ? 0.65 : 1;
        const views = await Promise.all(blocks.map(block =>
            this._block(block, this.w, Math.max(60, height * part)).catch(() => null)));
        if (turn !== this._turn)
            return;

        const content = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL, spacing: 8, valign: Gtk.Align.CENTER, vexpand: true,
        });
        views.filter(Boolean).forEach(v => content.append(v));
        this._figures = views.filter(v => v instanceof Figure);
        this._masks.visible = back && data.card.back.some(b => b.masks?.some(m => m.state === 'inactive'));
        const scroller = new Gtk.ScrolledWindow({
            child: content, vexpand: true, hscrollbar_policy: Gtk.PolicyType.NEVER,
        });
        const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 8});
        box.append(scroller);
        const main = back ? this._ratings(box, narrow) : this._flip(box);
        this._place.child = box;
        if (focus)
            main.grab_focus();
        // A resposta aparece logo, mesmo depois de uma pergunta comprida
        const answer = views[data.card.back.findIndex(b => b.answer)];
        if (back && answer) {
            box.add_tick_callback(() => {
                if (!answer.get_height())
                    return GLib.SOURCE_CONTINUE;
                const {vadjustment} = scroller;
                if (vadjustment.upper > vadjustment.page_size)
                    vadjustment.value = answer.compute_bounds(content)[1].get_y();
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _flip(box) {
        const button = new Gtk.Button({label: _('Show Answer'), css_classes: ['pill-small']});
        button.connect('clicked', () => this._show(true, true));
        box.append(button);
        return button;
    }

    _ratings(box, narrow) {
        const grid = new Gtk.Grid({column_spacing: 6, row_spacing: 4, column_homogeneous: true});
        const buttons = RATINGS().map(([id, name, style], i) => {
            const time = wait(this._data.card.waits[i]);
            const content = new Gtk.Box({
                orientation: narrow ? Gtk.Orientation.HORIZONTAL : Gtk.Orientation.VERTICAL,
                spacing: narrow ? 5 : 0, halign: Gtk.Align.CENTER,
            });
            content.append(label(name, 'caption-heading'));
            content.append(label(time, 'caption', 'numeric'));
            const button = new Gtk.Button({
                child: content, css_classes: ['rating', style], tooltip_text: `${name} (${i + 1})`,
            });
            button.update_property([Gtk.AccessibleProperty.LABEL], [`${name}, ${time}`]);
            button.connect('clicked', () => this._answer(id));
            grid.attach(button, narrow ? i % 2 : i, narrow ? Math.floor(i / 2) : 0, 1, 1);
            return button;
        });
        box.append(grid);
        return buttons[2];
    }

    async _block(block, width, height) {
        if (block.answer || block.line)
            return new Gtk.Separator();
        if (block.sound) {
            const file = Gio.File.new_for_path(`${this._data.media}/${block.sound}`);
            return iconButton('audio-volume-high-symbolic', _('Play'), () => {
                this._sound = Gtk.MediaFile.new_for_file(file);
                this._sound.play();
            }, 'raised');
        }
        if (block.image) {
            const file = Gio.File.new_for_path(`${this._data.media}/${block.image}`);
            const figure = new Figure(await picture(file, Math.round(Math.max(width, height) * 1.5)), block, width, height);
            const click = new Gtk.GestureClick();
            click.connect('released', () => this._enlarge(file, block, figure.revealed));
            figure.add_controller(click);
            figure.cursor = Gdk.Cursor.new_from_name('zoom-in', null);
            return figure;
        }
        const {dark, accent_color: tone} = Adw.StyleManager.get_default();
        const {red, green, blue} = Adw.AccentColor.to_standalone_rgba(tone, dark);
        const color = `#${[red, green, blue].map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('')}`;
        const text = new Gtk.Label({
            wrap: true, wrap_mode: Pango.WrapMode.WORD_CHAR, justify: Gtk.Justification.CENTER,
            halign: Gtk.Align.CENTER,
        });
        text.set_markup(block.text.replaceAll('@accent', color));
        const short = text.get_text().length < 60;
        fontSize(text, Math.clamp(Math.min(this.w / (short ? 16 : 24), this.h / (short ? 10 : 15)), 13, short ? 24 : 18));
        return text;
    }

    _reveal() {
        for (const figure of this._figures) {
            figure.revealed = !figure.revealed;
            figure.queue_draw();
        }
    }

    async _enlarge(file, block, revealed) {
        const {window, area} = this.desktop.current;
        const width = area.width * 0.85;
        const height = area.height * 0.8;
        const figure = new Figure(await picture(file, Math.round(Math.max(width, height))), block, width, height);
        figure.revealed = revealed;
        const dialog = new Adw.Dialog({title: this.config.path.at(-1), child: figure});
        const click = new Gtk.GestureClick();
        click.connect('released', () => dialog.close());
        figure.add_controller(click);
        dialog.present(window);
    }

    _answer(rating) {
        if (this._busy)
            return;
        const {id, reps} = this._data.card;
        const ms = Math.round((GLib.get_monotonic_time() - this._since) / 1000);
        this._ask('answer', {card: id, reps, rating, ms});
    }

    arrange() {
        if (this._data)
            this._show(this._back, false);
    }

    stop() {
        super.stop();
        this._sound?.pause();
    }

    edit() {
        pickDeck(this.desktop, ({profile, id, path}) => {
            Object.assign(this.config, {profile, deck: id, path});
            this.save();
            this._message('content-loading-symbolic', _('Loading…'));
            this._choose();
            this._ask('next');
        });
    }
});

function pickDeck(desktop, chosen) {
    const search = new Gtk.SearchEntry({placeholder_text: _('Search decks'), hexpand: true});
    const list = new Gtk.ListBox({
        css_classes: ['boxed-list'], selection_mode: Gtk.SelectionMode.NONE, valign: Gtk.Align.START,
        margin_start: 12, margin_end: 12, margin_top: 12, margin_bottom: 12,
    });
    const place = new Adw.Bin({child: new Adw.Spinner(), vexpand: true});
    const view = new Adw.ToolbarView({content: place});
    view.add_top_bar(new Adw.HeaderBar({title_widget: search}));
    const dialog = new Adw.Dialog({
        title: _('Choose a Deck'), child: view, focus_widget: search, content_width: 420, content_height: 480,
    });
    list.set_filter_func(row => plain(row.path.join(' ')).includes(plain(search.text.trim())));
    search.connect('search-changed', () => list.invalidate_filter());
    search.connect('stop-search', () => dialog.close());
    dialog.present(desktop.current.window);
    Anki.ask('decks').then(({decks}) => {
        const several = new Set(decks.map(d => d.profile)).size > 1;
        for (const deck of decks) {
            const parents = [...several ? [deck.profile] : [], ...deck.path.slice(0, -1)];
            const row = new Adw.ActionRow({
                title: deck.path.at(-1), subtitle: parents.join(' › '), use_markup: false, activatable: true,
                title_lines: 1, subtitle_lines: 1,
            });
            row.path = deck.path;
            [deck.new, deck.learn, deck.review].forEach((count, i) =>
                row.add_suffix(label(`${count}`, 'numeric', count ? COUNTS[i] : 'dimmed')));
            row.connect('activated', () => {
                dialog.close();
                chosen(deck);
            });
            list.append(row);
        }
        place.child = new Gtk.ScrolledWindow({child: list});
    }).catch(e => {
        console.warn(`Anki: ${e.message}`);
        place.child = new Adw.StatusPage({
            icon_name: 'dialog-warning-symbolic', title: _('Could not read the Anki collection'),
        });
    });
}
