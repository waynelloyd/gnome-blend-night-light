import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {
    MIN_KELVIN,
    MAX_KELVIN,
    isValidCoords,
    getSunTimes,
    formatHour,
} from './solar.js';

const GSD_COLOR_SCHEMA = 'org.gnome.settings-daemon.plugins.color';
const MODE_NICKS = ['automatic', 'manual', 'always'];

export default class GnomeBlendNightLightPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;

        const page = new Adw.PreferencesPage({
            title: 'Night Light',
            icon_name: 'night-light-symbolic',
        });
        window.add(page);

        // --- General group ---
        const generalGroup = new Adw.PreferencesGroup({
            title: 'Night Light',
            description: 'Makes the screen color warmer at night to reduce eye strain.',
        });
        page.add(generalGroup);

        const enabledRow = new Adw.SwitchRow({
            title: 'Night Light',
            subtitle: 'Enable the color temperature filter',
        });
        settings.bind('enabled', enabledRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        generalGroup.add(enabledRow);

        const modeRow = new Adw.ComboRow({
            title: 'Schedule',
            model: Gtk.StringList.new([
                'Sunset to Sunrise',
                'Manual Schedule',
                'Always On',
            ]),
        });
        const syncModeFromSettings = () => {
            const idx = MODE_NICKS.indexOf(settings.get_string('schedule-mode'));
            modeRow.selected = idx >= 0 ? idx : 0;
        };
        syncModeFromSettings();
        modeRow.connect('notify::selected', () => {
            const nick = MODE_NICKS[modeRow.selected] || 'automatic';
            if (settings.get_string('schedule-mode') !== nick)
                settings.set_string('schedule-mode', nick);
        });
        generalGroup.add(modeRow);

        // Color temperature row with scale
        const tempRow = new Adw.ActionRow({
            title: 'Color Temperature',
            subtitle: `${settings.get_int('temperature')} K`,
        });
        const tempScale = new Gtk.Scale({
            orientation: Gtk.Orientation.HORIZONTAL,
            adjustment: new Gtk.Adjustment({
                lower: MIN_KELVIN,
                upper: MAX_KELVIN,
                step_increment: 50,
                page_increment: 250,
                value: settings.get_int('temperature'),
            }),
            draw_value: false,
            hexpand: true,
            width_request: 220,
            valign: Gtk.Align.CENTER,
        });
        tempScale.add_mark(2700, Gtk.PositionType.BOTTOM, '2700 K');
        tempScale.add_mark(4000, Gtk.PositionType.BOTTOM, '4000 K');
        tempScale.connect('value-changed', () => {
            const k = Math.round(tempScale.get_value() / 50) * 50;
            tempRow.subtitle = `${k} K`;
            if (settings.get_int('temperature') !== k)
                settings.set_int('temperature', k);
        });
        tempRow.add_suffix(tempScale);
        generalGroup.add(tempRow);

        // --- Manual Schedule Times group ---
        const timesGroup = new Adw.PreferencesGroup({
            title: 'Manual Schedule Times',
            description: 'Used in Manual Schedule mode, or as fallback when no location is available.',
        });
        page.add(timesGroup);

        const makeTimeRow = (title, key) => {
            const row = new Adw.ActionRow({title});
            const box = new Gtk.Box({
                orientation: Gtk.Orientation.HORIZONTAL,
                spacing: 6,
                valign: Gtk.Align.CENTER,
            });
            const current = settings.get_double(key);
            const initH = Math.floor(current) % 24;
            const initM = Math.round((current - Math.floor(current)) * 60) % 60;

            const hourSpin = new Gtk.SpinButton({
                adjustment: new Gtk.Adjustment({lower: 0, upper: 23, step_increment: 1, value: initH}),
                numeric: true,
                wrap: true,
            });
            const colon = new Gtk.Label({label: ':'});
            const minSpin = new Gtk.SpinButton({
                adjustment: new Gtk.Adjustment({lower: 0, upper: 59, step_increment: 5, value: initM}),
                numeric: true,
                wrap: true,
            });

            const updateKey = () => {
                const val = hourSpin.get_value_as_int() + minSpin.get_value_as_int() / 60.0;
                settings.set_double(key, val);
            };
            hourSpin.connect('value-changed', updateKey);
            minSpin.connect('value-changed', updateKey);

            box.append(hourSpin);
            box.append(colon);
            box.append(minSpin);
            row.add_suffix(box);
            return row;
        };

        timesGroup.add(makeTimeRow('From (Sunset / Start)', 'schedule-start'));
        timesGroup.add(makeTimeRow('To (Sunrise / End)', 'schedule-end'));

        // --- Location for Sunset to Sunrise ---
        const locGroup = new Adw.PreferencesGroup({
            title: 'Sunrise & Sunset Location',
            description: 'Uses GNOME Location Services automatically when enabled in Settings → Privacy & Security → Location, or set manual coordinates below.',
        });
        page.add(locGroup);

        const sunPreviewRow = new Adw.ActionRow({
            title: "Today's Sunset & Sunrise",
            subtitle: 'Calculating…',
        });
        locGroup.add(sunPreviewRow);

        const manualLocRow = new Adw.SwitchRow({
            title: 'Use Manual Coordinates',
            subtitle: 'Calculate sunrise and sunset offline without GNOME Location Services',
        });
        settings.bind('use-manual-location', manualLocRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        locGroup.add(manualLocRow);

        const latRow = new Adw.SpinRow({
            title: 'Latitude',
            subtitle: 'Decimal degrees (+ North, - South)',
            digits: 4,
            adjustment: new Gtk.Adjustment({
                lower: -90.0,
                upper: 90.0,
                step_increment: 0.1,
                page_increment: 1.0,
                value: settings.get_double('manual-latitude'),
            }),
        });
        settings.bind('manual-latitude', latRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        locGroup.add(latRow);

        const lonRow = new Adw.SpinRow({
            title: 'Longitude',
            subtitle: 'Decimal degrees (+ East, - West)',
            digits: 4,
            adjustment: new Gtk.Adjustment({
                lower: -180.0,
                upper: 180.0,
                step_increment: 0.1,
                page_increment: 1.0,
                value: settings.get_double('manual-longitude'),
            }),
        });
        settings.bind('manual-longitude', lonRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        locGroup.add(lonRow);

        const updateSunPreview = () => {
            const manual = settings.get_boolean('use-manual-location');
            latRow.sensitive = manual;
            lonRow.sensitive = manual;

            let lat = null;
            let lon = null;
            let sourceLabel = '';

            if (manual) {
                lat = settings.get_double('manual-latitude');
                lon = settings.get_double('manual-longitude');
                sourceLabel = 'manual coordinates';
            } else {
                try {
                    const source = Gio.SettingsSchemaSource.get_default();
                    if (source && source.lookup(GSD_COLOR_SCHEMA, true)) {
                        const gsd = new Gio.Settings({schema_id: GSD_COLOR_SCHEMA});
                        const [gLat, gLon] = gsd.get_value('night-light-last-coordinates').deepUnpack();
                        if (isValidCoords(gLat, gLon)) {
                            lat = gLat;
                            lon = gLon;
                            sourceLabel = `GNOME Location (${lat.toFixed(2)}, ${lon.toFixed(2)})`;
                        }
                    }
                } catch (_e) {
                    // Ignore
                }
            }

            if (lat !== null && lon !== null && isValidCoords(lat, lon)) {
                const times = getSunTimes(new Date(), lat, lon);
                sunPreviewRow.subtitle =
                    `Sunset ${formatHour(times.sunset)} • Sunrise ${formatHour(times.sunrise)} (${sourceLabel})`;
            } else {
                sunPreviewRow.subtitle =
                    'No location yet — enable GNOME Location Services or turn on Manual Coordinates below.';
            }
        };

        const signalIds = [
            settings.connect('changed::use-manual-location', updateSunPreview),
            settings.connect('changed::manual-latitude', updateSunPreview),
            settings.connect('changed::manual-longitude', updateSunPreview),
        ];
        window.connect('close-request', () => {
            for (const id of signalIds)
                settings.disconnect(id);
            return false;
        });
        updateSunPreview();

        // --- About group ---
        const repoUrl = this.metadata.url || 'https://github.com/waynelloyd/gnome-blend-night-light';
        const aboutGroup = new Adw.PreferencesGroup({
            title: 'About',
        });
        page.add(aboutGroup);

        const repoRow = new Adw.ActionRow({
            title: 'GitHub Repository',
            subtitle: repoUrl,
            activatable: true,
        });
        repoRow.add_suffix(new Gtk.Image({icon_name: 'external-link-symbolic'}));
        repoRow.connect('activated', () => {
            Gio.AppInfo.launch_default_for_uri(repoUrl, null);
        });
        aboutGroup.add(repoRow);

        const issuesRow = new Adw.ActionRow({
            title: 'Report an Issue',
            subtitle: `${repoUrl}/issues`,
            activatable: true,
        });
        issuesRow.add_suffix(new Gtk.Image({icon_name: 'external-link-symbolic'}));
        issuesRow.connect('activated', () => {
            Gio.AppInfo.launch_default_for_uri(`${repoUrl}/issues`, null);
        });
        aboutGroup.add(issuesRow);

        const versionStr = this.metadata['version-name'] ?? this.metadata.version ?? '1.0';
        const versionRow = new Adw.ActionRow({
            title: this.metadata.name || 'GNOME Blend Night Light',
            subtitle: `Version ${versionStr} • GPL-2.0-or-later`,
        });
        aboutGroup.add(versionRow);
    }
}
