import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as QuickSettings from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';

import {
    MIN_KELVIN,
    MAX_KELVIN,
    kelvinToRgb,
    isValidCoords,
    solarNightFactor,
    getSunTimes,
    manualScheduleFactor,
    formatHour,
} from './solar.js';

const EFFECT_NAME = 'gnome-blend-night-light-effect';

const GSD_COLOR_SCHEMA = 'org.gnome.settings-daemon.plugins.color';
const GSD_COLOR_BUS = 'org.gnome.SettingsDaemon.Color';
const GSD_COLOR_PATH = '/org/gnome/SettingsDaemon/Color';
const GSD_COLOR_IFACE = `
<node>
  <interface name="org.gnome.SettingsDaemon.Color">
    <property name="NightLightActive" type="b" access="read"/>
    <property name="Temperature" type="u" access="read"/>
  </interface>
</node>`;
const GsdColorProxy = Gio.DBusProxy.makeProxyWrapper(GSD_COLOR_IFACE);

// Direct multiplicative-blend Clutter.Effect (no Clutter.OffscreenEffect FBO).
// Avoids redirecting Main.uiGroup to an offscreen texture, which eliminates
// cursor ghosting / stale damage trails and avoids allocating an extra FBO.
const NightLightBlendEffect = GObject.registerClass(
class NightLightBlendEffect extends Clutter.Effect {
    _init() {
        super._init();
        this._pipeline = null;
        this._r = 1.0;
        this._g = 1.0;
        this._b = 1.0;
    }

    setRgb(r, g, b) {
        if (Math.abs(this._r - r) < 1e-4 &&
            Math.abs(this._g - g) < 1e-4 &&
            Math.abs(this._b - b) < 1e-4)
            return;

        this._r = r;
        this._g = g;
        this._b = b;
        this._pipeline = null;
        this.queue_repaint();
        this.get_actor()?.queue_redraw();
    }

    vfunc_set_actor(actor) {
        if (!actor)
            this._pipeline = null;
        super.vfunc_set_actor(actor);
    }

    destroy() {
        this._pipeline = null;
    }

    vfunc_paint_node(node, paintContext) {
        const actor = this.get_actor();
        if (!actor)
            return;

        // Paint Main.uiGroup normally directly into the stage framebuffer
        const actorNode = new Clutter.ActorNode(actor, -1);
        node.add_child(actorNode);

        if (!this._pipeline) {
            const framebuffer = paintContext.get_framebuffer();
            const coglContext = framebuffer.get_context();

            const color = new Cogl.Color();
            color.init_from_4f(this._r, this._g, this._b, 1.0);

            this._pipeline = Cogl.Pipeline.new(coglContext);
            this._pipeline.set_blend('RGBA = ADD(SRC_COLOR*(DST_COLOR), 0)');
            this._pipeline.set_color(color);
        }

        const alloc = actor.get_allocation_box();
        const box = new Clutter.ActorBox();
        box.set_origin(0, 0);
        box.set_size(alloc.get_width(), alloc.get_height());

        const pipelineNode = new Clutter.PipelineNode(this._pipeline);
        pipelineNode.set_name('GNOME Blend Night Light');
        pipelineNode.add_rectangle(box);
        node.add_child(pipelineNode);
    }
});

const NightLightToggle = GObject.registerClass(
class NightLightToggle extends QuickSettings.QuickMenuToggle {
    _init(settings, openPrefsCallback) {
        super._init({
            title: 'Night Light',
            iconName: 'night-light-symbolic',
            toggleMode: true,
        });

        this._settings = settings;
        this._updatingSlider = false;

        this.menu.setHeader('night-light-symbolic', 'Night Light', 'Sunset to Sunrise');

        // Color Temperature slider
        const sliderItem = new PopupMenu.PopupBaseMenuItem({activate: false});
        const sliderBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            style: 'spacing: 6px;',
        });

        const labelRow = new St.BoxLayout({x_expand: true});
        const titleLabel = new St.Label({
            text: 'Color Temperature',
            x_expand: true,
        });
        this._tempLabel = new St.Label({text: ''});
        labelRow.add_child(titleLabel);
        labelRow.add_child(this._tempLabel);

        this._slider = new Slider(this._kelvinToSlider(this._settings.get_int('temperature')));
        this._slider.x_expand = true;
        this._slider.connect('notify::value', () => {
            if (this._updatingSlider)
                return;
            const kelvin = this._sliderToKelvin(this._slider.value);
            this._tempLabel.text = `${kelvin} K`;
            if (this._settings.get_int('temperature') !== kelvin)
                this._settings.set_int('temperature', kelvin);
        });

        sliderBox.add_child(labelRow);
        sliderBox.add_child(this._slider);
        sliderItem.add_child(sliderBox);
        this.menu.addMenuItem(sliderItem);

        // Schedule Mode selector
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._modeItems = new Map();
        const modes = [
            ['automatic', 'Sunset to Sunrise'],
            ['manual', 'Manual Schedule'],
            ['always', 'Always On'],
        ];
        for (const [nick, label] of modes) {
            const item = new PopupMenu.PopupMenuItem(label);
            item.connect('activate', () => {
                this._settings.set_string('schedule-mode', nick);
                if (!this._settings.get_boolean('enabled'))
                    this._settings.set_boolean('enabled', true);
            });
            this.menu.addMenuItem(item);
            this._modeItems.set(nick, item);
        }

        // Settings button
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const prefsItem = new PopupMenu.PopupMenuItem('Night Light Settings…');
        prefsItem.connect('activate', () => {
            this.menu.close();
            openPrefsCallback();
        });
        this.menu.addMenuItem(prefsItem);

        this._settings.bind(
            'enabled',
            this,
            'checked',
            Gio.SettingsBindFlags.DEFAULT
        );

        this._settingsChangedIds = [
            this._settings.connect('changed::temperature', () => this._syncControls()),
            this._settings.connect('changed::schedule-mode', () => this._syncControls()),
        ];

        this._syncControls();
    }

    _kelvinToSlider(kelvin) {
        return (kelvin - MIN_KELVIN) / (MAX_KELVIN - MIN_KELVIN);
    }

    _sliderToKelvin(value) {
        const raw = MIN_KELVIN + value * (MAX_KELVIN - MIN_KELVIN);
        return Math.round(raw / 50) * 50;
    }

    _syncControls() {
        const kelvin = this._settings.get_int('temperature');
        this._tempLabel.text = `${kelvin} K`;
        this._updatingSlider = true;
        this._slider.value = this._kelvinToSlider(kelvin);
        this._updatingSlider = false;

        const currentMode = this._settings.get_string('schedule-mode');
        for (const [nick, item] of this._modeItems) {
            item.setOrnament(nick === currentMode
                ? PopupMenu.Ornament.DOT
                : PopupMenu.Ornament.NONE);
        }
    }

    setStatus(subtitle, headerSubtitle) {
        this.subtitle = subtitle;
        if (headerSubtitle !== undefined)
            this.menu.setHeader('night-light-symbolic', 'Night Light', headerSubtitle);
    }

    destroy() {
        if (this._settingsChangedIds && this._settings) {
            for (const id of this._settingsChangedIds)
                this._settings.disconnect(id);
            this._settingsChangedIds = null;
        }
        this._settings = null;
        super.destroy();
    }
});

const NightLightIndicator = GObject.registerClass(
class NightLightIndicator extends QuickSettings.SystemIndicator {
    _init(settings, openPrefsCallback) {
        super._init();

        this._indicator = this._addIndicator();
        this._indicator.icon_name = 'night-light-symbolic';
        this._indicator.visible = false;

        this.toggle = new NightLightToggle(settings, openPrefsCallback);
        this.quickSettingsItems.push(this.toggle);
    }

    setStatus(active, subtitle, headerSubtitle) {
        this._indicator.visible = active;
        this.toggle.setStatus(subtitle, headerSubtitle);
    }

    destroy() {
        this.quickSettingsItems.forEach(item => item.destroy());
        this._indicator.destroy();
        super.destroy();
    }
});

export default class GnomeBlendNightLightExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._gsdSettings = this._loadGsdColorSettings();
        this._cancellable = new Gio.Cancellable();
        this._effect = null;
        this._timerId = null;
        this._gsdProxy = null;
        this._gsdSignalId = null;
        this._gsdCoordsSignalId = null;
        this._builtinIndicator = null;
        this._builtinVisibleId = null;
        this._monitorManager = null;
        this._nativeSupportedId = null;

        this._indicator = new NightLightIndicator(this._settings, () => {
            this.openPreferences();
        });
        Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);

        // If Mutter gains native Night Light support (e.g. a Mutter 50 CTM backport),
        // automatically stand down so native Night Light takes over with zero conflict.
        this._monitorManager = global.backend?.get_monitor_manager?.() ?? null;
        if (this._monitorManager) {
            this._nativeSupportedId = this._monitorManager.connect(
                'notify::night-light-supported',
                () => this._sync()
            );
        }

        // Watch GNOME's built-in Night Light top-bar indicator so we never show
        // two moon icons when gsd-color is also active.
        this._builtinIndicator = Main.panel.statusArea.quickSettings._nightLight?._indicator ?? null;
        if (this._builtinIndicator) {
            this._builtinVisibleId = this._builtinIndicator.connect(
                'notify::visible',
                () => this._sync()
            );
        }

        this._settingsIds = [
            this._settings.connect('changed::enabled', () => this._onSettingsChanged()),
            this._settings.connect('changed::temperature', () => this._onSettingsChanged()),
            this._settings.connect('changed::schedule-mode', () => this._onSettingsChanged()),
            this._settings.connect('changed::schedule-start', () => this._onSettingsChanged()),
            this._settings.connect('changed::schedule-end', () => this._onSettingsChanged()),
            this._settings.connect('changed::use-manual-location', () => this._onSettingsChanged()),
            this._settings.connect('changed::manual-latitude', () => this._onSettingsChanged()),
            this._settings.connect('changed::manual-longitude', () => this._onSettingsChanged()),
        ];

        if (this._gsdSettings) {
            this._gsdCoordsSignalId = this._gsdSettings.connect(
                'changed::night-light-last-coordinates',
                () => this._sync()
            );
        }

        try {
            new GsdColorProxy(
                Gio.DBus.session,
                GSD_COLOR_BUS,
                GSD_COLOR_PATH,
                (proxy, error) => {
                    if (!this._settings || this._cancellable?.is_cancelled())
                        return;
                    if (error) {
                        this._gsdProxy = null;
                        return;
                    }
                    this._gsdProxy = proxy;
                    this._gsdSignalId = proxy.connect('g-properties-changed', () => {
                        this._sync();
                    });
                    this._sync();
                },
                this._cancellable
            );
        } catch (_e) {
            this._gsdProxy = null;
        }

        // Smooth 30-second tick for twilight / manual schedule transitions
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 30, () => {
            this._sync();
            return GLib.SOURCE_CONTINUE;
        });

        this._syncToGsdSettings();
        this._sync();
    }

    _loadGsdColorSettings() {
        try {
            const source = Gio.SettingsSchemaSource.get_default();
            if (source && source.lookup(GSD_COLOR_SCHEMA, true))
                return new Gio.Settings({schema_id: GSD_COLOR_SCHEMA});
        } catch (_e) {
            // Optional integration
        }
        return null;
    }

    _isNativeNightLightSupported() {
        return Boolean(this._monitorManager?.night_light_supported);
    }

    _syncToGsdSettings() {
        if (!this._gsdSettings || !this._settings || this._isNativeNightLightSupported())
            return;

        try {
            const enabled = this._settings.get_boolean('enabled');
            const mode = this._settings.get_string('schedule-mode');
            const temp = this._settings.get_int('temperature');
            const start = this._settings.get_double('schedule-start');
            const end = this._settings.get_double('schedule-end');
            const useManualLoc = this._settings.get_boolean('use-manual-location');

            // Keep gsd-color running in automatic mode so GeoClue updates coordinates
            const wantGsdEnabled = enabled && mode === 'automatic' && !useManualLoc;
            if (this._gsdSettings.get_boolean('night-light-enabled') !== wantGsdEnabled)
                this._gsdSettings.set_boolean('night-light-enabled', wantGsdEnabled);

            if (this._gsdSettings.get_boolean('night-light-schedule-automatic') !== true)
                this._gsdSettings.set_boolean('night-light-schedule-automatic', true);

            if (this._gsdSettings.get_uint('night-light-temperature') !== temp)
                this._gsdSettings.set_uint('night-light-temperature', temp);

            if (Math.abs(this._gsdSettings.get_double('night-light-schedule-from') - start) > 0.01)
                this._gsdSettings.set_double('night-light-schedule-from', start);

            if (Math.abs(this._gsdSettings.get_double('night-light-schedule-to') - end) > 0.01)
                this._gsdSettings.set_double('night-light-schedule-to', end);
        } catch (_e) {
            // Non-fatal
        }
    }

    _getGsdCoordinates() {
        if (!this._gsdSettings)
            return null;
        try {
            const [lat, lon] = this._gsdSettings.get_value('night-light-last-coordinates').deepUnpack();
            if (isValidCoords(lat, lon))
                return {lat, lon};
        } catch (_e) {
            // Ignore
        }
        return null;
    }

    _onSettingsChanged() {
        this._syncToGsdSettings();
        this._sync();
    }

    _computeState() {
        if (!this._settings.get_boolean('enabled')) {
            return {
                active: false,
                kelvin: MAX_KELVIN,
                subtitle: null,
                headerSubtitle: 'Off',
            };
        }

        const targetKelvin = this._settings.get_int('temperature');
        const mode = this._settings.get_string('schedule-mode');
        const now = new Date();

        if (mode === 'always') {
            const active = targetKelvin < MAX_KELVIN;
            return {
                active,
                kelvin: targetKelvin,
                subtitle: active ? `${targetKelvin} K` : 'Neutral',
                headerSubtitle: `Always On • ${targetKelvin} K`,
            };
        }

        if (mode === 'manual') {
            const start = this._settings.get_double('schedule-start');
            const end = this._settings.get_double('schedule-end');
            const factor = manualScheduleFactor(now, start, end);
            const rangeStr = `${formatHour(start)}–${formatHour(end)}`;

            if (factor <= 0.001) {
                return {
                    active: false,
                    kelvin: MAX_KELVIN,
                    subtitle: `Until ${formatHour(start)}`,
                    headerSubtitle: `Manual (${rangeStr})`,
                };
            }

            const k = Math.round(MAX_KELVIN - factor * (MAX_KELVIN - targetKelvin));
            return {
                active: k < MAX_KELVIN,
                kelvin: k,
                subtitle: `${k} K`,
                headerSubtitle: `Manual (${rangeStr}) • ${k} K`,
            };
        }

        // mode === 'automatic' (Sunset to Sunrise)
        const useManualLoc = this._settings.get_boolean('use-manual-location');
        if (useManualLoc) {
            const lat = this._settings.get_double('manual-latitude');
            const lon = this._settings.get_double('manual-longitude');
            return this._computeSolarState(now, lat, lon, targetKelvin);
        }

        const gsdCoords = this._getGsdCoordinates();
        if (gsdCoords) {
            const times = getSunTimes(now, gsdCoords.lat, gsdCoords.lon);
            const sunHeader = `Sunset ${formatHour(times.sunset)} • Sunrise ${formatHour(times.sunrise)}`;

            // Prefer gsd-color's own smooth twilight calculation when available
            if (this._gsdProxy && this._gsdProxy.NightLightActive !== null &&
                this._gsdProxy.NightLightActive !== undefined) {
                if (this._gsdProxy.NightLightActive) {
                    const gsdTemp = this._gsdProxy.Temperature || targetKelvin;
                    const k = Math.max(MIN_KELVIN, Math.min(MAX_KELVIN, gsdTemp));
                    return {
                        active: k < MAX_KELVIN,
                        kelvin: k,
                        subtitle: `${k} K`,
                        headerSubtitle: sunHeader,
                    };
                }
                return {
                    active: false,
                    kelvin: MAX_KELVIN,
                    subtitle: `Until ${formatHour(times.sunset)}`,
                    headerSubtitle: sunHeader,
                };
            }

            return this._computeSolarState(now, gsdCoords.lat, gsdCoords.lon, targetKelvin);
        }

        // No GeoClue location yet and no manual coordinates: fall back to schedule hours
        const start = this._settings.get_double('schedule-start');
        const end = this._settings.get_double('schedule-end');
        const factor = manualScheduleFactor(now, start, end);
        const fallbackHeader = `Fallback ${formatHour(start)}–${formatHour(end)} (no location)`;

        if (factor <= 0.001) {
            return {
                active: false,
                kelvin: MAX_KELVIN,
                subtitle: `Until ${formatHour(start)}`,
                headerSubtitle: fallbackHeader,
            };
        }

        const k = Math.round(MAX_KELVIN - factor * (MAX_KELVIN - targetKelvin));
        return {
            active: k < MAX_KELVIN,
            kelvin: k,
            subtitle: `${k} K`,
            headerSubtitle: fallbackHeader,
        };
    }

    _computeSolarState(now, lat, lon, targetKelvin) {
        const times = getSunTimes(now, lat, lon);
        const sunHeader = `Sunset ${formatHour(times.sunset)} • Sunrise ${formatHour(times.sunrise)}`;
        const factor = solarNightFactor(now, lat, lon);

        if (factor <= 0.001) {
            return {
                active: false,
                kelvin: MAX_KELVIN,
                subtitle: `Until ${formatHour(times.sunset)}`,
                headerSubtitle: sunHeader,
            };
        }

        const k = Math.round(MAX_KELVIN - factor * (MAX_KELVIN - targetKelvin));
        return {
            active: k < MAX_KELVIN,
            kelvin: k,
            subtitle: `${k} K`,
            headerSubtitle: sunHeader,
        };
    }

    _attachEffect() {
        if (this._effect)
            return;
        this._effect = new NightLightBlendEffect();
        Main.uiGroup.add_effect_with_name(EFFECT_NAME, this._effect);
        Main.uiGroup.queue_redraw();
    }

    _detachEffect() {
        if (!this._effect)
            return;
        Main.uiGroup.remove_effect_by_name(EFFECT_NAME);
        this._effect.destroy();
        this._effect = null;
        Main.uiGroup.queue_redraw();
    }

    _sync() {
        if (!this._settings || !this._indicator)
            return;

        if (this._isNativeNightLightSupported()) {
            this._detachEffect();
            this._indicator.toggle.visible = false;
            this._indicator.setStatus(false, null, 'Handled natively by GNOME');
            return;
        }

        this._indicator.toggle.visible = true;

        const {active, kelvin, subtitle, headerSubtitle} = this._computeState();
        if (active) {
            this._attachEffect();
            const [r, g, b] = kelvinToRgb(kelvin);
            this._effect.setRgb(r, g, b);
        } else {
            this._detachEffect();
        }

        const builtinVisible = Boolean(
            this._builtinIndicator?.visible || this._gsdProxy?.NightLightActive
        );
        this._indicator.setStatus(active && !builtinVisible, subtitle, headerSubtitle);
    }

    disable() {
        if (this._cancellable) {
            this._cancellable.cancel();
            this._cancellable = null;
        }
        if (this._timerId) {
            GLib.Source.remove(this._timerId);
            this._timerId = null;
        }
        if (this._monitorManager && this._nativeSupportedId) {
            this._monitorManager.disconnect(this._nativeSupportedId);
            this._nativeSupportedId = null;
        }
        this._monitorManager = null;
        if (this._builtinIndicator && this._builtinVisibleId) {
            this._builtinIndicator.disconnect(this._builtinVisibleId);
            this._builtinVisibleId = null;
        }
        this._builtinIndicator = null;
        if (this._gsdProxy && this._gsdSignalId) {
            this._gsdProxy.disconnect(this._gsdSignalId);
            this._gsdSignalId = null;
        }
        this._gsdProxy = null;

        if (this._gsdSettings && this._gsdCoordsSignalId) {
            this._gsdSettings.disconnect(this._gsdCoordsSignalId);
            this._gsdCoordsSignalId = null;
        }
        this._gsdSettings = null;

        if (this._settingsIds && this._settings) {
            for (const id of this._settingsIds)
                this._settings.disconnect(id);
            this._settingsIds = null;
        }

        this._detachEffect();

        if (this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }

        this._settings = null;
    }
}
