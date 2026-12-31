// Pure math utilities shared by extension.js and prefs.js:
// - Kelvin -> normalized sRGB multipliers
// - NOAA solar elevation & sunrise/sunset calculation
// - Smooth twilight and manual schedule transitions

export const MIN_KELVIN = 1700;
export const MAX_KELVIN = 6500;

const DEG2RAD = Math.PI / 180.0;
const RAD2DEG = 180.0 / Math.PI;
const TRANSITION_HOURS = 0.5; // 30-minute smooth fade for manual schedule

// Normalize Tanner Helland blackbody curve so 6500 K maps to exact (1.0, 1.0, 1.0).
const REF_G_6500 = 99.4708025861 * Math.log(65.0) - 161.1195681661;
const REF_B_6500 = 138.5177312231 * Math.log(55.0) - 305.0447927307;

export function kelvinToRgb(kelvin) {
    const k = Math.max(MIN_KELVIN, Math.min(MAX_KELVIN, kelvin));
    if (k >= MAX_KELVIN)
        return [1.0, 1.0, 1.0];

    const t = k / 100.0;
    const r = 1.0;
    const gRaw = 99.4708025861 * Math.log(t) - 161.1195681661;
    const g = Math.max(0.0, Math.min(1.0, gRaw / REF_G_6500));

    let b = 0.0;
    if (t > 19.0) {
        const bRaw = 138.5177312231 * Math.log(t - 10.0) - 305.0447927307;
        b = Math.max(0.0, Math.min(1.0, bRaw / REF_B_6500));
    }

    return [r, g, b];
}

export function isValidCoords(lat, lon) {
    return Number.isFinite(lat) && Number.isFinite(lon) &&
        lat >= -90.0 && lat <= 90.0 &&
        lon >= -180.0 && lon <= 180.0;
}

/**
 * NOAA approximate solar elevation angle in degrees for a JS Date and (lat, lon).
 * Accurate to within ~0.1 deg (1-2 minutes for sunrise/sunset).
 */
export function solarElevationDeg(date, latDeg, lonDeg) {
    // Julian Day from Unix timestamp
    const jd = date.getTime() / 86400000.0 + 2440587.5;
    const jc = (jd - 2451545.0) / 36525.0;

    // Geometric mean longitude & anomaly of the Sun (degrees)
    const l0 = (280.46646 + jc * (36000.76983 + 0.0003032 * jc)) % 360.0;
    const m = 357.52911 + jc * (35999.05029 - 0.0001537 * jc);
    const mRad = m * DEG2RAD;

    // Eccentricity of Earth's orbit
    const e = 0.016708634 - jc * (0.000042037 + 0.0000001267 * jc);

    // Sun's equation of center
    const c = Math.sin(mRad) * (1.914602 - jc * (0.004817 + 0.000014 * jc)) +
        Math.sin(2.0 * mRad) * (0.019993 - 0.000101 * jc) +
        Math.sin(3.0 * mRad) * 0.000289;

    const trueLong = l0 + c;
    const omega = 125.04 - 1934.136 * jc;
    const appLong = trueLong - 0.00569 - 0.00478 * Math.sin(omega * DEG2RAD);

    // Obliquity of the ecliptic
    const meanObliq = 23.0 + (26.0 + (21.448 - jc * (46.815 + jc * (0.00059 - jc * 0.001813))) / 60.0) / 60.0;
    const obliqCorr = meanObliq + 0.00256 * Math.cos(omega * DEG2RAD);

    // Solar declination
    const sinDecl = Math.sin(obliqCorr * DEG2RAD) * Math.sin(appLong * DEG2RAD);
    const declRad = Math.asin(sinDecl);

    // Equation of time (minutes)
    const y = Math.tan((obliqCorr / 2.0) * DEG2RAD);
    const y2 = y * y;
    const l0Rad = l0 * DEG2RAD;
    const eqTime = 4.0 * RAD2DEG * (
        y2 * Math.sin(2.0 * l0Rad) -
        2.0 * e * Math.sin(mRad) +
        4.0 * e * y2 * Math.sin(mRad) * Math.cos(2.0 * l0Rad) -
        0.5 * y2 * y2 * Math.sin(4.0 * l0Rad) -
        1.25 * e * e * Math.sin(2.0 * mRad)
    );

    // True solar time (minutes) from UTC
    const utcMinutes = date.getUTCHours() * 60.0 +
        date.getUTCMinutes() +
        date.getUTCSeconds() / 60.0;
    const trueSolarTime = ((utcMinutes + eqTime + 4.0 * lonDeg) % 1440.0 + 1440.0) % 1440.0;

    // Hour angle (degrees)
    const hourAngle = trueSolarTime / 4.0 - 180.0;

    const latRad = latDeg * DEG2RAD;
    const haRad = hourAngle * DEG2RAD;

    const cosZenith = Math.max(-1.0, Math.min(1.0,
        Math.sin(latRad) * Math.sin(declRad) +
        Math.cos(latRad) * Math.cos(declRad) * Math.cos(haRad)
    ));
    const zenithDeg = Math.acos(cosZenith) * RAD2DEG;
    return 90.0 - zenithDeg;
}

/**
 * Smooth night-light intensity factor in [0.0, 1.0] based on solar elevation.
 * Transitions smoothly from +2 deg (golden hour) to -6 deg (civil twilight),
 * closely matching GNOME's native Night Light transition.
 */
export function solarNightFactor(date, latDeg, lonDeg) {
    const elev = solarElevationDeg(date, latDeg, lonDeg);
    const DAY_EDGE = 2.0;
    const NIGHT_EDGE = -6.0;

    if (elev >= DAY_EDGE)
        return 0.0;
    if (elev <= NIGHT_EDGE)
        return 1.0;

    const u = (DAY_EDGE - elev) / (DAY_EDGE - NIGHT_EDGE);
    return u * u * (3.0 - 2.0 * u); // smoothstep
}

/**
 * Compute today's local sunrise and sunset hours (0..24) where solar elevation
 * crosses -0.833 deg (standard refraction + solar radius). Returns {sunrise, sunset}
 * (each number or null for polar day/night).
 */
export function getSunTimes(date, latDeg, lonDeg) {
    const HORIZON = -0.833;
    const startOfDay = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
    const stepMin = 10;
    let sunrise = null;
    let sunset = null;

    let prevElev = solarElevationDeg(startOfDay, latDeg, lonDeg);
    for (let m = stepMin; m <= 1440; m += stepMin) {
        const curDate = new Date(startOfDay.getTime() + m * 60000);
        const curElev = solarElevationDeg(curDate, latDeg, lonDeg);

        if (sunrise === null && prevElev < HORIZON && curElev >= HORIZON) {
            const frac = (HORIZON - prevElev) / (curElev - prevElev);
            sunrise = (m - stepMin + frac * stepMin) / 60.0;
        } else if (sunset === null && prevElev >= HORIZON && curElev < HORIZON) {
            const frac = (prevElev - HORIZON) / (prevElev - curElev);
            sunset = (m - stepMin + frac * stepMin) / 60.0;
        }
        prevElev = curElev;
    }

    return {sunrise, sunset};
}

export function manualScheduleFactor(date, startHour, endHour) {
    const hour = date.getHours() + date.getMinutes() / 60.0 + date.getSeconds() / 3600.0;
    const elapsed = (hour - startHour + 24.0) % 24.0;
    const duration = (endHour - startHour + 24.0) % 24.0;
    if (duration <= 0.001)
        return 1.0;
    if (elapsed >= duration)
        return 0.0;

    const ramp = Math.min(TRANSITION_HOURS, duration / 2.0);
    if (elapsed < ramp) {
        const u = elapsed / ramp;
        return u * u * (3.0 - 2.0 * u);
    }
    if (elapsed > duration - ramp) {
        const u = (duration - elapsed) / ramp;
        return u * u * (3.0 - 2.0 * u);
    }
    return 1.0;
}

export function formatHour(hourFloat) {
    if (hourFloat === null || hourFloat === undefined || !Number.isFinite(hourFloat))
        return '--:--';
    const totalMins = Math.round(((hourFloat % 24.0) + 24.0) % 24.0 * 60.0) % 1440;
    const h = Math.floor(totalMins / 60);
    const m = totalMins % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}
