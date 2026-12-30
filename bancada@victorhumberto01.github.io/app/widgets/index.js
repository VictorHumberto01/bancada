import {_} from '../i18n.js';
import {hasAnki} from '../anki.js';
import {AnkiDeck} from './anki.js';
import {Breathe, Cards, Habits, Notes, Tasks} from './daily.js';
import {Music, Photos, Weather} from './media.js';
import {hasWeather} from './places.js';
import {Apps, Folder, Recent} from './shelf.js';
import {Batteries, Controls, Network, System} from './system.js';
import {Analog, Calendar, Clock, Countdown, Moon, Pomodoro, Stopwatch, World, Year} from './time.js';

// Tamanhos do menu, em pixels; viram um número inteiro de células da grade
export const SIZES = {small: [190, 190], medium: [400, 190], large: [400, 400]};

export const CATEGORIES = () => ({
    time: _('Time'),
    day: _('Everyday'),
    study: _('Study and Focus'),
    media: _('Music and Photos'),
    files: _('Files and Apps'),
    system: _('System'),
});

let cache = null;

export function WIDGETS() {
    return cache ??= Object.fromEntries([
        // [id, categoria, tipo, nome, descrição, ícone, tamanho inicial, tamanho mínimo]
        ['clock', 'time', Clock, _('Clock'), _('Time and date'), 'preferences-system-time', [190, 150], [100, 90]],
        ['analog', 'time', Analog, _('Analog Clock'), _('A dial with hands'), 'preferences-system-time', [190, 190], [100, 90]],
        ['world', 'time', World, _('World Clock'), _('The time in other cities'), 'mark-location', [400, 190], [150, 150]],
        ['calendar', 'time', Calendar, _('Calendar'), _('The day or the whole month'), 'x-office-calendar', [290, 290], [140, 140]],
        ['year', 'time', Year, _('Year Progress'), _('A dot for each day of the year'), 'view-app-grid', [400, 190], [180, 150]],
        ['moon', 'time', Moon, _('Moon'), _('Tonight’s phase and the next full moon'), 'weather-clear-night', [190, 190], [140, 150]],
        ['countdown', 'time', Countdown, _('Countdown'), _('Days until a date that matters'), 'alarm', [190, 190], [140, 140]],
        ['weather', 'day', Weather, _('Weather'), _('Now, the next hours and days'), 'weather-few-clouds', [400, 190], [170, 150]],
        ['tasks', 'day', Tasks, _('Tasks'), _('A list to check off'), 'checkbox-checked', [250, 290], [170, 170]],
        ['notes', 'day', Notes, _('Notes'), _('Text saved as you type'), 'document-edit', [250, 190], [140, 100]],
        ['habits', 'day', Habits, _('Habits'), _('Mark each day and keep the streak'), 'starred', [300, 190], [190, 150]],
        ['breathe', 'day', Breathe, _('Breathe'), _('A guided breathing break'), 'face-smile', [190, 190], [140, 140]],
        ['cards', 'study', Cards, _('Flashcards'), _('Study cards that return at the right time'), 'accessories-dictionary', [300, 190], [190, 170]],
        ['anki', 'study', AnkiDeck, 'Anki', _('Review a deck from the Anki app'), 'accessories-dictionary', [400, 400], [210, 210]],
        ['pomodoro', 'study', Pomodoro, _('Pomodoro'), _('Rounds of focus and rest'), 'alarm', [190, 250], [170, 170]],
        ['stopwatch', 'study', Stopwatch, _('Stopwatch'), _('Time with laps'), 'document-open-recent', [190, 190], [170, 120]],
        ['music', 'media', Music, _('Now Playing'), _('Cover and controls of the current player'), 'audio-x-generic', [400, 170], [170, 170]],
        ['photos', 'media', Photos, _('Photos'), _('Pictures from a folder, taking turns'), 'image-x-generic', [300, 190], [100, 90]],
        ['folder', 'files', Folder, _('Folder'), _('See and drop files without opening it'), 'folder', [400, 290], [180, 170]],
        ['recent', 'files', Recent, _('Recent Files'), _('What you opened last'), 'document-open-recent', [300, 250], [170, 120]],
        ['apps', 'files', Apps, _('Favorite Apps'), _('The apps pinned to your dock'), 'view-app-grid', [400, 190], [90, 90]],
        ['system', 'system', System, _('System'), _('Processor, memory and disk'), 'computer', [250, 190], [170, 170]],
        ['network', 'system', Network, _('Network'), _('Download and upload speed'), 'network-transmit-receive', [250, 190], [170, 150]],
        ['batteries', 'system', Batteries, _('Batteries'), _('This computer and Bluetooth devices'), 'battery', [190, 190], [100, 130]],
        ['controls', 'system', Controls, _('Quick Controls'), _('Dark style, night light and more'), 'preferences-system', [190, 190], [170, 170]],
    ].filter(([id]) => ({weather: hasWeather, anki: hasAnki})[id] ?? true).map(([id, category, type, name, about, icon, [width, height], min]) =>
        [id, {category, type, name, about, icon: `${icon}-symbolic`, width, height, min}]));
}
