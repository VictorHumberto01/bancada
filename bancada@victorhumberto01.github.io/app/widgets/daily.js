import Adw from 'gi://Adw?version=1';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk?version=4.0';
import Pango from 'gi://Pango';
import {_, format, ngettext} from '../i18n.js';
import {Widget, accent, clear, drawing, fontSize, heading, iconButton, isoDay, label, now,
    placeholder, setColor} from './base.js';
import {form, group, listEditor} from './dialogs.js';

const COLORS = () => [
    ['', _('Default')], ['yellow', _('Yellow')], ['green', _('Green')], ['blue', _('Blue')],
    ['pink', _('Pink')], ['purple', _('Purple')],
];

const scroller = child => new Gtk.ScrolledWindow({
    child, vexpand: true, hscrollbar_policy: Gtk.PolicyType.NEVER,
});

export const Notes = GObject.registerClass(
class BancadaNotes extends Widget {
    _init(config, desktop) {
        super._init(config, desktop);
        this._head = heading(config.title || _('Notes'));
        const text = new Gtk.TextView({
            wrap_mode: Gtk.WrapMode.WORD_CHAR, accepts_tab: false, css_classes: ['inline'],
        });
        text.update_property([Gtk.AccessibleProperty.LABEL], [_('Notes')]);
        text.buffer.text = config.text ?? '';
        text.buffer.connect('changed', () => {
            config.text = text.buffer.text;
            this.save();
        });
        this.body.append(this._head);
        this.body.append(scroller(text));
        this._paint();
    }

    _paint() {
        this.css_classes = ['widget', 'notes', ...this.config.color ? [`paper-${this.config.color}`] : []];
    }

    edit() {
        const {config} = this;
        const title = new Adw.EntryRow({title: _('Title'), text: config.title ?? ''});
        const color = new Adw.ComboRow({
            title: _('Color'), model: Gtk.StringList.new(COLORS().map(([, name]) => name)),
        });
        color.selected = Math.max(0, COLORS().findIndex(([id]) => id === (config.color ?? '')));
        form(this.desktop, _('Notes'), [group('', [title, color])], () => {
            config.title = title.text.trim();
            config.color = COLORS()[color.selected][0];
            this._head.title.label = config.title || _('Notes');
            this._paint();
            this.save();
        });
    }
});

export const Tasks = GObject.registerClass(
class BancadaTasks extends Widget {
    _init(config, desktop) {
        super._init(config, desktop);
        config.items ??= [];
        this._left = label('', 'dimmed', 'numeric');
        this._clean = iconButton('edit-clear-all-symbolic', _('Remove finished tasks'), () => {
            config.items = config.items.filter(i => !i.done);
            this._changed();
        });
        this._head = heading(_('Tasks'), this._left, this._clean);
        this._list = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 2});
        const entry = new Gtk.Entry({placeholder_text: _('New task'), css_classes: ['soft']});
        entry.connect('activate', () => {
            if (!entry.text.trim())
                return;
            config.items.push({text: entry.text.trim(), done: false});
            entry.text = '';
            this._changed();
        });
        [this._head, scroller(this._list), entry].forEach(w => this.body.append(w));
        this._fill();
    }

    _changed() {
        this.save();
        this._fill();
    }

    _fill() {
        clear(this._list);
        const {items} = this.config;
        const left = items.filter(i => !i.done).length;
        this._left.label = left ? `${left}` : '';
        this._clean.visible = left < items.length;
        for (const item of [...items].sort((a, b) => a.done - b.done)) {
            const text = new Gtk.Label({label: item.text, wrap: true, xalign: 0, wrap_mode: Pango.WrapMode.WORD_CHAR});
            const check = new Gtk.CheckButton({child: text, active: item.done, css_classes: ['selection-mode']});
            if (item.done)
                text.css_classes = ['done'];
            check.connect('toggled', () => {
                item.done = check.active;
                // Deixa a marca aparecer antes de a tarefa descer na lista
                GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
                    this._changed();
                    return GLib.SOURCE_REMOVE;
                });
            });
            this._list.append(check);
        }
    }
});

export const Habits = GObject.registerClass(
class BancadaHabits extends Widget {
    _init(config, desktop) {
        super._init(config, desktop, 300);
        config.habits ??= [_('Drink water'), _('Exercise'), _('Read')].map(name => ({name, days: []}));
        this._grid = new Gtk.Grid({column_spacing: 4, row_spacing: 4, vexpand: true, valign: Gtk.Align.CENTER});
        this.body.append(this._grid);
    }

    arrange() {
        this._fill();
    }

    refresh() {
        if (this._today !== isoDay(now()))
            this._fill();
    }

    _streak(days) {
        let date = now();
        // O dia de hoje ainda pode ser marcado: não quebra a sequência
        if (!days.includes(isoDay(date)))
            date = date.add_days(-1);
        let count = 0;
        for (; days.includes(isoDay(date)); date = date.add_days(-1))
            count++;
        return count;
    }

    _fill() {
        clear(this._grid);
        const today = now();
        this._today = isoDay(today);
        const week = Math.clamp(Math.floor((this.w - 96) / 30), 1, 7);
        const dates = Array.from({length: week}, (_x, i) => today.add_days(i - week + 1));
        const {habits} = this.config;
        dates.forEach((date, i) => {
            const day = label(date.format('%a').slice(0, 1).toUpperCase(), 'caption', i === week - 1 ? 'accent' : 'dimmed');
            this._grid.attach(day, i + 1, 0, 1, 1);
        });
        habits.slice(0, Math.max(1, Math.floor((this.h - 24) / 34))).forEach((habit, row) => {
            const streak = this._streak(habit.days);
            const name = label(habit.name);
            name.xalign = 0;
            name.hexpand = true;
            const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, hexpand: true, valign: Gtk.Align.CENTER});
            box.append(name);
            if (streak > 1) {
                const fire = label(format(_('%d in a row'), streak), 'caption', 'dimmed');
                fire.xalign = 0;
                box.append(fire);
            }
            this._grid.attach(box, 0, row + 1, 1, 1);
            dates.forEach((date, i) => {
                const day = isoDay(date);
                const button = new Gtk.ToggleButton({
                    active: habit.days.includes(day), css_classes: ['circular', 'habit'],
                    valign: Gtk.Align.CENTER, halign: Gtk.Align.CENTER,
                    tooltip_text: `${habit.name}, ${date.format('%x')}`,
                });
                button.connect('toggled', () => {
                    habit.days = habit.days.filter(d => d !== day);
                    if (button.active)
                        habit.days.push(day);
                    habit.days = habit.days.sort().slice(-400);
                    this.save();
                    // Refaz a grade só depois que o botão terminar o clique
                    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                        this._fill();
                        return GLib.SOURCE_REMOVE;
                    });
                });
                this._grid.attach(button, i + 1, row + 1, 1, 1);
            });
        });
    }

    edit() {
        form(this.desktop, _('Habits'), [listEditor('', _('New habit'), this.config.habits, {
            text: h => h.name, create: name => ({name, days: []}), max: 12,
        })], () => {
            this.save();
            this._fill();
        });
    }
});

// Repetição espaçada: quanto mais acertos, mais tempo até o cartão voltar
const WAIT_DAYS = [0, 1, 3, 7, 15, 30];

export const Cards = GObject.registerClass(
class BancadaCards extends Widget {
    _init(config, desktop) {
        super._init(config, desktop, 600);
        config.cards ??= [];
        this._head = heading(config.title || _('Flashcards'), this._left = label('', 'dimmed', 'numeric'));
        this._place = new Adw.Bin({vexpand: true});
        this.body.append(this._head);
        this.body.append(this._place);
        this._pick();
    }

    get _due() {
        const today = isoDay(now());
        return this.config.cards.filter(c => (c.due ?? '') <= today)
            .sort((a, b) => (a.seen ?? 0) - (b.seen ?? 0));
    }

    _pick() {
        this._card = this._due[0] ?? null;
        this._show(false);
    }

    _show(back) {
        const {cards} = this.config;
        const due = this._due.length;
        this._left.label = due ? `${due}` : '';
        if (cards.length === 0) {
            this._place.child = placeholder('accessories-dictionary-symbolic', _('Create cards to study'),
                _('Add Cards…'), () => this.edit());
            return;
        }
        if (!this._card) {
            this._place.child = placeholder('emblem-ok-symbolic', _('All reviewed for today!'),
                _('Study Anyway'), () => {
                    cards.forEach(c => (c.due = ''));
                    this._pick();
                });
            return;
        }
        const text = new Gtk.Label({
            label: back ? this._card.back : this._card.front, wrap: true, vexpand: true,
            wrap_mode: Pango.WrapMode.WORD_CHAR, justify: Gtk.Justification.CENTER,
            css_classes: back ? ['accent'] : [],
        });
        fontSize(text, Math.clamp(Math.min(this.w / 11, this.h / 7), 14, 28));
        const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 6});
        box.append(scroller(text));
        const buttons = new Gtk.Box({spacing: 8, homogeneous: true});
        const button = (name, style, run) => {
            const b = new Gtk.Button({label: name, css_classes: ['pill-small', style]});
            b.connect('clicked', run);
            buttons.append(b);
        };
        if (back) {
            button(_('Missed'), 'error', () => this._answer(false));
            button(_('Got It'), 'success', () => this._answer(true));
        } else {
            button(_('Show Answer'), 'flip', () => this._show(true));
        }
        box.append(buttons);
        this._place.child = box;
    }

    _answer(right) {
        const card = this._card;
        card.box = right ? Math.min((card.box ?? 0) + 1, WAIT_DAYS.length - 1) : 0;
        card.due = isoDay(now().add_days(WAIT_DAYS[card.box]));
        card.seen = Date.now();
        this.save();
        this._pick();
    }

    arrange() {
        this._show(false);
    }

    refresh() {
        if (!this._card)
            this._pick();
    }

    edit() {
        const {config} = this;
        const title = new Adw.EntryRow({title: _('Subject'), text: config.title ?? ''});
        const front = new Adw.EntryRow({title: _('Question')});
        const back = new Adw.EntryRow({title: _('Answer')});
        const add = new Adw.ButtonRow({title: _('Add Card'), start_icon_name: 'list-add-symbolic'});
        const holder = new Adw.Bin();
        const list = () => {
            holder.child = listEditor(_('Cards'), '', config.cards, {
                text: c => `${c.front} → ${c.back}`, max: 0,
            });
        };
        const create = () => {
            if (!front.text.trim() || !back.text.trim())
                return;
            config.cards.push({front: front.text.trim(), back: back.text.trim(), box: 0, due: ''});
            front.text = back.text = '';
            front.grab_focus();
            this.save();
            list();
        };
        add.connect('activated', create);
        back.connect('entry-activated', create);
        list();
        const cards = new Adw.PreferencesGroup();
        cards.add(holder);
        form(this.desktop, _('Flashcards'), [group('', [title]), group(_('New Card'), [front, back, add]), cards], () => {
            config.title = title.text.trim();
            this._head.title.label = config.title || _('Flashcards');
            this.save();
            this._pick();
        });
    }
});

// Inspirar, segurar e soltar o ar, em segundos
const BREATH = [4, 4, 6];
const BREATH_ROUNDS = 5;

export const Breathe = GObject.registerClass(
class BancadaBreathe extends Widget {
    _init(config, desktop) {
        super._init(config, desktop);
        this._tick = 0;
        this._area = drawing(80, 80, (cr, w, h) => this._draw(cr, w, h));
        this._area.vexpand = this._area.hexpand = true;
        this._text = label(_('Breathe'), 'heading');
        const overlay = new Gtk.Overlay({child: this._area});
        this._text.halign = this._text.valign = Gtk.Align.CENTER;
        overlay.add_overlay(this._text);
        const button = new Gtk.Button({
            child: overlay, css_classes: ['flat', 'bare'], vexpand: true,
            tooltip_text: _('Click to start or stop'),
        });
        button.connect('clicked', () => this._toggle());
        this.body.append(button);
        this._size = 0.45;
    }

    _toggle() {
        if (this._tick) {
            this._finish();
            return;
        }
        let start = 0;
        const cycle = BREATH.reduce((a, b) => a + b);
        const ease = t => 0.5 - Math.cos(Math.PI * t) / 2;
        this._tick = this._area.add_tick_callback((_a, clock) => {
            start ||= clock.get_frame_time();
            const time = (clock.get_frame_time() - start) / GLib.USEC_PER_SEC;
            if (time >= cycle * BREATH_ROUNDS) {
                this._tick = 0;
                this._finish();
                return GLib.SOURCE_REMOVE;
            }
            const [into, hold, out] = BREATH;
            const t = time % cycle;
            const text = t < into ? _('Breathe in') : t < into + hold ? _('Hold') : _('Breathe out');
            if (this._text.label !== text)
                this._text.label = text;
            this._size = 0.45 + 0.55 * (t < into ? ease(t / into)
                : t < into + hold ? 1 : 1 - ease((t - into - hold) / out));
            this._area.queue_draw();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _finish() {
        if (this._tick)
            this._area.remove_tick_callback(this._tick);
        this._tick = 0;
        this._size = 0.45;
        this._text.label = _('Breathe');
        this._area.queue_draw();
    }

    _draw(cr, w, h) {
        const r = Math.min(w, h) / 2 - 2;
        for (const [scale, alpha] of [[1, 0.14], [0.8, 0.2], [0.6, 0.3]]) {
            setColor(cr, accent(), alpha);
            cr.arc(w / 2, h / 2, r * this._size * scale, 0, 2 * Math.PI);
            cr.fill();
        }
    }

    stop() {
        super.stop();
        this._finish();
    }
});
