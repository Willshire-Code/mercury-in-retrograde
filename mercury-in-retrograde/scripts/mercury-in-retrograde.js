const MODULE_ID = "mercury-in-retrograde";

/* -------------------------------------------- */
/*  Mercury retrograde calculation              */
/* -------------------------------------------- */

// JPL approximate Keplerian elements (valid 1800-2050 AD).
// Each entry: [value at J2000, rate per Julian century]
const ELEMENTS = {
  mercury: {
    a:    [0.38709927, 0.00000037],
    e:    [0.20563593, 0.00001906],
    I:    [7.00497902, -0.00594749],
    L:    [252.25032350, 149472.67411175],
    peri: [77.45779628, 0.16047689],
    node: [48.33076593, -0.12534081]
  },
  earth: {
    a:    [1.00000261, 0.00000562],
    e:    [0.01671123, -0.00004392],
    I:    [-0.00001531, -0.01294668],
    L:    [100.46457166, 35999.37244981],
    peri: [102.93768193, 0.32327364],
    node: [0.0, 0.0]
  }
};

const RAD = Math.PI / 180;

/** Julian date from a JS Date */
const toJD = (date) => date.getTime() / 86400000 + 2440587.5;

/** Heliocentric ecliptic (J2000) x,y position in AU for a body at Julian date jd */
function heliocentric(body, jd) {
  const T = (jd - 2451545.0) / 36525;
  const el = {};
  for (const [k, [v0, rate]] of Object.entries(ELEMENTS[body])) el[k] = v0 + rate * T;

  const omega = (el.peri - el.node) * RAD;
  const Omega = el.node * RAD;
  const I = el.I * RAD;
  let M = (((el.L - el.peri) % 360) + 360) % 360 * RAD;

  // Solve Kepler's equation M = E - e sin E
  let E = M + el.e * Math.sin(M);
  for (let i = 0; i < 20; i++) {
    const dE = (E - el.e * Math.sin(E) - M) / (1 - el.e * Math.cos(E));
    E -= dE;
    if (Math.abs(dE) < 1e-10) break;
  }

  const xp = el.a * (Math.cos(E) - el.e);
  const yp = el.a * Math.sqrt(1 - el.e * el.e) * Math.sin(E);

  const cw = Math.cos(omega), sw = Math.sin(omega);
  const cO = Math.cos(Omega), sO = Math.sin(Omega);
  const cI = Math.cos(I);

  return {
    x: (cw * cO - sw * sO * cI) * xp - (sw * cO + cw * sO * cI) * yp,
    y: (cw * sO + sw * cO * cI) * xp - (sw * sO - cw * cO * cI) * yp
  };
}

/** Geocentric ecliptic longitude of Mercury, in radians */
function mercuryLongitude(jd) {
  const m = heliocentric("mercury", jd);
  const e = heliocentric("earth", jd);
  return Math.atan2(m.y - e.y, m.x - e.x);
}

/** True if Mercury's apparent longitude is decreasing on the given date */
function isMercuryRetrograde(date = new Date()) {
  const jd = toJD(date);
  const step = 0.5; // days
  let delta = mercuryLongitude(jd + step) - mercuryLongitude(jd - step);
  while (delta > Math.PI) delta -= 2 * Math.PI;
  while (delta < -Math.PI) delta += 2 * Math.PI;
  return delta < 0;
}

/** Resolves the current state (cached per day), honoring the manual override */
let cache = { day: null, retro: false };

function retrogradeNow() {
  const mode = game.settings.get(MODULE_ID, "mode");
  if (mode === "retrograde") return true;
  if (mode === "direct") return false;

  const day = new Date().toDateString();
  if (cache.day !== day) cache = { day, retro: isMercuryRetrograde(new Date()) };
  return cache.retro;
}

/* -------------------------------------------- */
/*  Rounding logic                              */
/* -------------------------------------------- */

// Matches "/ 2", "/2", "* 0.5", "*.5" (but not "/ 20", "/ 2.5", etc.)
const HALF_PATTERN = /\/\s*2(?![\d.])|\*\s*0?\.5(?!\d)/;

function applyHalfRounding(roll) {
  if (roll._total === undefined || roll._total === null) return;
  if (!HALF_PATTERN.test(roll.formula)) return;

  const retro = retrogradeNow();
  if (!Number.isInteger(roll._total)) {
    roll._total = retro ? Math.floor(roll._total) : Math.ceil(roll._total);
  }
  roll.options ??= {};
  roll.options.mercuryRetrograde = retro;
}

/* -------------------------------------------- */
/*  Chat badge                                  */
/* -------------------------------------------- */

function addBadge(message, root) {
  if (!game.settings.get(MODULE_ID, "showBadge")) return;
  const roll = message.rolls?.find(r => r.options?.mercuryRetrograde !== undefined);
  if (!roll || root.querySelector(".mercury-badge")) return;

  const retro = roll.options.mercuryRetrograde;
  const badge = document.createElement("div");
  badge.className = "mercury-badge";
  badge.textContent = retro
    ? "☿ Mercury is in retrograde (rounded down)"
    : "☿ Mercury is direct (rounded up)";
  badge.style.cssText = `font-size: 0.8em; font-style: italic; text-align: center;
    margin-top: 2px; color: ${retro ? "#b33" : "#2a7"};`;

  const target = root.querySelector(".dice-total") ?? root.querySelector(".message-content");
  target?.insertAdjacentElement(target.classList.contains("dice-total") ? "afterend" : "beforeend", badge);
}

/* -------------------------------------------- */
/*  Hooks                                       */
/* -------------------------------------------- */

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, "mode", {
    name: "Mercury Status",
    hint: "Automatic calculates Mercury's real-world retrograde status from today's date. Override it manually if you like.",
    scope: "world",
    config: true,
    type: String,
    default: "auto",
    choices: {
      auto: "Automatic (real-world date)",
      retrograde: "Always retrograde (round down)",
      direct: "Always direct (round up)"
    }
  });

  game.settings.register(MODULE_ID, "showBadge", {
    name: "Show Mercury status in chat",
    hint: "Adds a 'Mercury is in retrograde / direct' note to half rolls.",
    scope: "client",
    config: true,
    type: Boolean,
    default: true
  });

  // Patch async and sync evaluation. Subclasses (e.g. system damage rolls)
  // inherit from Roll.prototype, so this covers them too.
  const proto = Roll.prototype;

  const origEvaluate = proto._evaluate;
  proto._evaluate = async function (...args) {
    const result = await origEvaluate.apply(this, args);
    applyHalfRounding(this);
    return result;
  };

  if (typeof proto._evaluateSync === "function") {
    const origSync = proto._evaluateSync;
    proto._evaluateSync = function (...args) {
      const result = origSync.apply(this, args);
      applyHalfRounding(this);
      return result;
    };
  }
});

Hooks.once("setup", () => {
  game.modules.get(MODULE_ID).api = {
    isRetrograde: (date) => isMercuryRetrograde(date ?? new Date())
  };
});

Hooks.once("ready", () => {
  const retro = retrogradeNow();
  console.log(`${MODULE_ID} | Mercury is ${retro ? "in RETROGRADE: half rolls round down" : "direct: half rolls round up"}.`);
});

// Foundry v13+
Hooks.on("renderChatMessageHTML", (message, html) => addBadge(message, html));

// Foundry v11-12 (jQuery)
Hooks.on("renderChatMessage", (message, html) => {
  if (game.release.generation >= 13) return;
  addBadge(message, html[0] ?? html);
});