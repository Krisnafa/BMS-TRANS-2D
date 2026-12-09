(() => {
  const canvas = document.getElementById("gameCanvas");
  const ctx = canvas.getContext("2d", { alpha: false }) || canvas.getContext("2d");

  // Hilangkan kilatan layar biru muda transparan bawaan WebView/browser saat canvas disentuh
  canvas.style.webkitTapHighlightColor = "transparent";
  canvas.style.touchAction = "none";
  canvas.style.userSelect = "none";
  canvas.style.webkitUserSelect = "none";
  canvas.style.outline = "none";

  let physW = window.innerWidth;
  let physH = window.innerHeight;
  let viewW = physW;
  let viewH = physH;
  let virtualRot = 0; // 0 = normal, 1 = +90deg (virtual landscape inside physical portrait), -1 = -90deg (virtual portrait inside physical landscape)

  const settings = {
    bgmEnabled: false,
    sfxEnabled: true,
    trafficDensity: "NORMAL", // "SEPI" (3) | "NORMAL" (5) | "RAMAI" (8)
    weatherMode: "AUTO",      // "AUTO" | "CLEAR" | "RAIN"
    timeMode: "REALTIME",     // "REALTIME" | "MORNING" | "AFTERNOON" | "EVENING" | "NIGHT"
    orientationMode: "AUTO",  // "AUTO" | "LANDSCAPE" | "PORTRAIT"
  };

  function recomputeVirtualViewport() {
    const isPhysPortrait = physH > physW;
    if (settings.orientationMode === "LANDSCAPE" && isPhysPortrait) {
      virtualRot = 1;
      viewW = physH;
      viewH = physW;
    } else if (settings.orientationMode === "PORTRAIT" && !isPhysPortrait) {
      virtualRot = -1;
      viewW = physH;
      viewH = physW;
    } else {
      virtualRot = 0;
      viewW = physW;
      viewH = physH;
    }
  }

  function toVirtualCoords(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    if (virtualRot === 1) {
      // Physical (px, py) in [0..physW, 0..physH] -> Virtual (vx, vy) in [0..physH, 0..physW]
      return { x: py, y: physW - px };
    }
    if (virtualRot === -1) {
      // Physical (px, py) in [0..physW, 0..physH] -> Virtual (vx, vy) in [0..physH, 0..physW]
      return { x: physH - py, y: px };
    }
    return { x: px, y: py };
  }

  function getPointerPos(e) {
    return toVirtualCoords(e.clientX, e.clientY);
  }

  // Hilangkan tombol BGM di pojok kanan atas jika ada di DOM
  const bgmBtn = document.getElementById("bgmBtn");
  if (bgmBtn) {
    bgmBtn.style.display = "none";
    bgmBtn.remove();
  }

  // =========================================================================
  // 1. GLOBAL VARIABLES, GAME STATE & STORAGE KEYS
  // =========================================================================
  const STORAGE_SAVES_KEY = "bms_trans_2d_saves_v1";
  const STORAGE_SETTINGS_KEY = "bms_trans_2d_settings_v1";
  const LEGACY_SAVES_KEY = "bus_nusantara_2d_saves_v1";
  const LEGACY_SETTINGS_KEY = "bus_nusantara_2d_settings_v1";

  // Game State: "MENU" | "PLAYING" | "PAUSED"
  let gameState = "MENU";
  // Active Modal: null | "SETTINGS" | "LOAD" | "SAVE"
  let activeModal = null;
  let menuButtons = [];
  let hoveredButtonId = null;

  const SPEEDO_DISPLAY_MAX = 250.0;
  const MAX_SPEED_KMH = SPEEDO_DISPLAY_MAX; // Sinkron dengan skala maksimum speedometer (250 KM/H)
  const MAX_REV_SPEED_KMH = 25.0;
  const WORLD_PX_PER_KMH = 0.115;
  const MAX_RENDER_DPR = 3.0; // Native HiDPI sharpness penuh + optimasi batching & sprite cache agar tetap 60 FPS

  // Cache offscreen sprite untuk radial glow agar tidak membuat gradient atau blur tiap frame
  const glowSpriteCache = new Map();
  function getCachedGlowSprite(key, stops) {
    let sprite = glowSpriteCache.get(key);
    if (sprite) return sprite;
    const size = 128;
    const half = size * 0.5;
    const off = document.createElement("canvas");
    off.width = size;
    off.height = size;
    const octx = off.getContext("2d");
    const grad = octx.createRadialGradient(half, half, 1, half, half, half);
    for (let i = 0; i < stops.length; i++) {
      grad.addColorStop(stops[i][0], stops[i][1]);
    }
    octx.fillStyle = grad;
    octx.fillRect(0, 0, size, size);
    glowSpriteCache.set(key, off);
    return off;
  }

  function drawCachedGlow(targetCtx, cx, cy, rx, ry, key, stops) {
    const sprite = getCachedGlowSprite(key, stops);
    targetCtx.drawImage(sprite, cx - rx, cy - ry, rx * 2, ry * 2);
  }

  function drawNeonTubeFast(targetCtx, x1, y1, x2, y2, coreColor, glowColor, width = 2.6) {
    targetCtx.lineCap = "round";
    targetCtx.strokeStyle = glowColor;
    targetCtx.lineWidth = width * 2.8;
    targetCtx.beginPath();
    targetCtx.moveTo(x1, y1);
    targetCtx.lineTo(x2, y2);
    targetCtx.stroke();

    targetCtx.strokeStyle = coreColor;
    targetCtx.lineWidth = width;
    targetCtx.beginPath();
    targetCtx.moveTo(x1, y1);
    targetCtx.lineTo(x2, y2);
    targetCtx.stroke();
  }
  const PX_PER_KM = 2500;
  const CAMERA_ZOOM = 0.65; // Zoom-out 35% untuk pandangan sekitar yang lebih luas

  const MAX_FUEL = 100.0;
  const FUEL_PRICE_PER_PERCENT = 1500; // Rp 1.500 per 1% BBM
  let fuel = 88.0;
  let isRefueling = false;
  let fuelWarningCooldown = 0.0;
  let spbuHintCooldown = 0.0;

  let speed = 0.0;       // range -25 .. 250 (KM/H)
  let R_D = false;       // false = R (reverse), true = D (drive)
  let N = true;          // true = Neutral
  let n = 0.0;           // neutral rev counter (0 .. 2)
  let jarum = 0.0;       // speedometer needle value (0 .. 250)
  let ss = true;         // true = engine OFF, false = engine ON
  let horn = false;      // horn active state
  let doorOpen = false;  // false = pintu tertutup, true = pintu terbuka
  let doorProgress = 0.0; // 0.0 (tertutup) .. 1.0 (terbuka penuh)
  let doorHintCooldown = 0.0;

  // 6-Speed Manual Transmission & Clutch State ("R", "N", "1", "2", "3", "4", "5", "6")
  const GEAR_ORDER = ["R", "N", "1", "2", "3", "4", "5", "6"];
  const GEAR_SPECS = {
    R:   { label: "R", maxSpeed: 25,  minSpeed: 0,  peakAccel: 0.17,  engineBrake: 0.11,  gateCol: 3, gateRow: 1, color: "#f87171" },
    N:   { label: "N", maxSpeed: 0,   minSpeed: 0,  peakAccel: 0,     engineBrake: 0,     gateCol: 3, gateRow: 0, color: "#fbbf24" },
    "1": { label: "1", maxSpeed: 20,  minSpeed: 0,  peakAccel: 0.34,  engineBrake: 0.12,  gateCol: 0, gateRow: 0, color: "#34d399" },
    "2": { label: "2", maxSpeed: 40,  minSpeed: 8,  peakAccel: 0.29,  engineBrake: 0.095, gateCol: 0, gateRow: 1, color: "#34d399" },
    "3": { label: "3", maxSpeed: 55,  minSpeed: 22, peakAccel: 0.245, engineBrake: 0.078, gateCol: 1, gateRow: 0, color: "#38bdf8" },
    "4": { label: "4", maxSpeed: 70,  minSpeed: 36, peakAccel: 0.20,  engineBrake: 0.064, gateCol: 1, gateRow: 1, color: "#38bdf8" },
    "5": { label: "5", maxSpeed: 100, minSpeed: 52, peakAccel: 0.165, engineBrake: 0.052, gateCol: 2, gateRow: 0, color: "#a78bfa" },
    "6": { label: "6", maxSpeed: 200, minSpeed: 75, peakAccel: 0.135, engineBrake: 0.040, gateCol: 2, gateRow: 1, color: "#f472b6" },
  };
  let currentGear = "N";
  let shifterGateX = 3.0;
  let shifterGateY = 0.0;
  let shifterVelX = 0.0;
  let shifterVelY = 0.0;
  let shifterDragging = false;
  let shifterPointerId = null;

  let koplingPressed = false;
  let clutchEngage = 1.0;        // 0.0 = kopling diinjak penuh, 1.0 = kopling terhubung penuh
  let engineRpm = 0.0;           // 0 (OFF), 750 (idle) .. 3200 (redline)
  let clutchHintCooldown = 0.0;
  let prevRemPressed = false;
  let highSpeedBrakeAccum = 0.0;
  let prevGasPressed = false;
  let lastTurboBoost = 0.0;

  let gasPressed = false;
  let remPressed = false;
  let hornTimer = null;
  let startTimer = null;
  let simTime = 0;
  let lastFrameTime = null;

  // Settings (Persisted in localStorage)
  function loadSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_SETTINGS_KEY) || localStorage.getItem(LEGACY_SETTINGS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (typeof parsed.bgmEnabled === "boolean") settings.bgmEnabled = parsed.bgmEnabled;
        if (typeof parsed.sfxEnabled === "boolean") settings.sfxEnabled = parsed.sfxEnabled;
        if (["SEPI", "NORMAL", "RAMAI"].includes(parsed.trafficDensity)) {
          settings.trafficDensity = parsed.trafficDensity;
        }
        if (["AUTO", "CLEAR", "RAIN"].includes(parsed.weatherMode)) {
          settings.weatherMode = parsed.weatherMode;
        }
        if (["REALTIME", "MORNING", "AFTERNOON", "EVENING", "NIGHT"].includes(parsed.timeMode)) {
          settings.timeMode = parsed.timeMode;
        }
        if (["AUTO", "LANDSCAPE", "PORTRAIT"].includes(parsed.orientationMode)) {
          settings.orientationMode = parsed.orientationMode;
        }
      }
    } catch (_) {}
  }

  function saveSettings() {
    try {
      localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(settings));
    } catch (_) {}
  }
  loadSettings();

  // Economy, Passenger & Ticket System
  let money = 150000;
  let passengers = 0;
  const MAX_PASSENGERS = 40;
  const FARE_PER_PASSENGER = 15000;
  let ticketsCount = 0;

  let toastText = "";
  let toastBgColor = "rgba(15, 23, 42, 0.78)";
  let toastTimer = 0;

  function formatRupiah(amount) {
    const neg = amount < 0;
    const absStr = Math.abs(Math.round(amount)).toString();
    const formatted = absStr.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    return (neg ? "-Rp " : "Rp ") + formatted;
  }

  function showToast(msg, duration = 2.8, bg = "rgba(16, 185, 129, 0.92)") {
    toastText = msg;
    toastTimer = duration;
    toastBgColor = bg;
  }

  // =========================================================================
  // 2. REAL-TIME DAY/NIGHT CYCLE & WEATHER SYSTEM
  // =========================================================================
  const WEATHER_CLEAR_DUR = 120.0;
  const WEATHER_CLOUDY_DUR = 60.0;
  const WEATHER_RAIN_DUR = 30.0;
  const WEATHER_TOTAL_DUR = WEATHER_CLEAR_DUR + WEATHER_CLOUDY_DUR + WEATHER_RAIN_DUR;

  function getEffectiveDayPhase() {
    if (settings.timeMode === "MORNING") return 0.31;    // ~07:26 Pagi
    if (settings.timeMode === "AFTERNOON") return 0.52;  // ~12:28 Siang
    if (settings.timeMode === "EVENING") return 0.74;    // ~17:45 Sore
    if (settings.timeMode === "NIGHT") return 0.92;      // ~22:05 Malam
    const now = new Date();
    const secOfDay =
      now.getHours() * 3600 +
      now.getMinutes() * 60 +
      now.getSeconds() +
      now.getMilliseconds() / 1000;
    return (secOfDay / 86400) % 1.0;
  }

  let dayPhase = getEffectiveDayPhase();

  function applyScreenOrientationLock(mode) {
    try {
      if (screen.orientation && typeof screen.orientation.lock === "function") {
        if (mode === "LANDSCAPE") {
          screen.orientation.lock("landscape").catch(() => {});
        } else if (mode === "PORTRAIT") {
          screen.orientation.lock("portrait").catch(() => {});
        } else if (typeof screen.orientation.unlock === "function") {
          screen.orientation.unlock();
        }
      }
    } catch (_) {}
  }

  function getEffectivePortrait(w = viewW, h = viewH) {
    if (settings.orientationMode === "PORTRAIT") return true;
    if (settings.orientationMode === "LANDSCAPE") return false;
    return h > w;
  }

  function cycleOrientationMode(showFeedback = true) {
    const order = ["AUTO", "LANDSCAPE", "PORTRAIT"];
    const labels = {
      AUTO: "Orientasi Otomatis (Mengikuti Layar)",
      LANDSCAPE: "Orientasi Virtual Landscape (Mendatar)",
      PORTRAIT: "Orientasi Virtual Portrait (Tegak)",
    };
    const next = order[(order.indexOf(settings.orientationMode) + 1) % order.length];
    settings.orientationMode = next;
    saveSettings();
    recomputeVirtualViewport();
    applyScreenOrientationLock(next);
    if (showFeedback) {
      showToast(`🔄 ${labels[next]}`, 2.2, "rgba(15, 23, 42, 0.88)");
    }
  }

  let weatherState = "CLEAR"; // "CLEAR" | "CLOUDY" | "RAIN"
  let weatherCloudiness = 0.0;
  let weatherRainIntensity = 0.0;
  let lightningFlash = 0.0;
  let nextLightningTimer = 7.0;

  const rainDrops = [];
  for (let i = 0; i < 95; i++) {
    rainDrops.push({
      x: Math.random() * 1600,
      y: Math.random() * 900,
      len: 5 + Math.random() * 5,
      speed: 12 + Math.random() * 6,
    });
  }

  const rainSplashes = [];
  const tireSplashes = [];

  function updateWeatherAndTime(dt, stepScale = 1.0) {
    // 1. Update Real-Time Day/Night Phase
    dayPhase = getEffectiveDayPhase();

    // 2. Update Weather (Hujan Sedang)
    let targetCloud = 0.0;
    let targetRain = 0.0;

    if (settings.weatherMode === "CLEAR") {
      weatherState = "CLEAR";
      targetCloud = 0.0;
      targetRain = 0.0;
    } else if (settings.weatherMode === "RAIN") {
      weatherState = "RAIN";
      targetCloud = 0.85;
      targetRain = 0.62;
    } else {
      const wCycle = simTime % WEATHER_TOTAL_DUR;
      if (wCycle < WEATHER_CLEAR_DUR) {
        weatherState = "CLEAR";
        if (wCycle < 4.0) {
          const k = 1.0 - wCycle / 4.0;
          targetCloud = k * 0.55;
          targetRain = k * 0.35;
        } else if (wCycle > WEATHER_CLEAR_DUR - 5.0) {
          targetCloud = ((wCycle - (WEATHER_CLEAR_DUR - 5.0)) / 5.0) * 0.6;
        }
      } else if (wCycle < WEATHER_CLEAR_DUR + WEATHER_CLOUDY_DUR) {
        weatherState = "CLOUDY";
        const cTime = wCycle - WEATHER_CLEAR_DUR;
        targetCloud = 0.6 + Math.min(0.25, (cTime / WEATHER_CLOUDY_DUR) * 0.25);
        if (cTime > WEATHER_CLOUDY_DUR - 3.0) {
          targetRain = ((cTime - (WEATHER_CLOUDY_DUR - 3.0)) / 3.0) * 0.3;
        }
      } else {
        weatherState = "RAIN";
        const rTime = wCycle - (WEATHER_CLEAR_DUR + WEATHER_CLOUDY_DUR);
        targetCloud = 0.85;
        if (rTime < 2.5) {
          targetRain = 0.3 + (rTime / 2.5) * 0.32;
        } else if (rTime > WEATHER_RAIN_DUR - 3.0) {
          targetRain = Math.max(0, ((WEATHER_RAIN_DUR - rTime) / 3.0) * 0.62);
        } else {
          targetRain = 0.62;
        }
      }
    }

    const cloudLerp = 1 - Math.pow(1 - 0.04, stepScale);
    const rainLerp = 1 - Math.pow(1 - 0.06, stepScale);
    weatherCloudiness += (targetCloud - weatherCloudiness) * cloudLerp;
    weatherRainIntensity += (targetRain - weatherRainIntensity) * rainLerp;

    if (lightningFlash > 0) {
      lightningFlash = Math.max(0, lightningFlash - dt * 3.8);
    }
    if (weatherRainIntensity > 0.55) {
      nextLightningTimer -= dt;
      if (nextLightningTimer <= 0) {
        lightningFlash = 0.38;
        nextLightningTimer = 14.0 + Math.random() * 12.0;
        sfx.playThunder();
      }
    }
  }

  function getLightingState() {
    // dayPhase: 0.00 = 00:00, 0.25 = 06:00 (Pagi), 0.50 = 12:00 (Siang), 0.75 = 18:00 (Sore), 0.90 = 21:36 (Malam)
    let dayFactor = 0.0;
    let twilight = 0.0;

    if (dayPhase >= 0.22 && dayPhase < 0.33) {
      // Pagi hari: transisi fajar ke pagi cerah
      const k = (dayPhase - 0.22) / 0.11;
      dayFactor = 0.35 + k * 0.55;
      twilight = Math.sin(k * Math.PI) * 0.55;
    } else if (dayPhase >= 0.33 && dayPhase <= 0.67) {
      // Siang hari: terang penuh
      const noonCurve = Math.sin(((dayPhase - 0.33) / 0.34) * Math.PI);
      dayFactor = 0.90 + noonCurve * 0.10;
      twilight = 0.0;
    } else if (dayPhase > 0.67 && dayPhase <= 0.79) {
      // Sore hari: hangat keemasan lalu meredup menjelang malam
      const k = (dayPhase - 0.67) / 0.12;
      dayFactor = Math.max(0.12, 0.90 * (1.0 - k * 0.85));
      twilight = Math.sin(k * Math.PI) * 0.85;
    } else {
      // Malam hari (00:00 - 05:16 dan 18:57 - 24:00)
      dayFactor = 0.06;
      twilight = 0.0;
    }

    twilight = twilight * (1.0 - weatherCloudiness * 0.65);
    const effectiveLight = dayFactor * (1.0 - weatherCloudiness * 0.22);

    // Pagi & Siang: darkness = 0 (tidak gelap), Sore: sedikit redup hangat, Malam: gelap terkendali
    const darkness = Math.max(0, Math.min(0.42, (1.0 - effectiveLight) * 0.44));

    // Lampu (PJU, sorot lampu, headlight/taillight) HANYA menyala saat sore senja/malam atau hujan lebat (TIDAK nyala terus saat pagi/siang)
    const lampsOn = effectiveLight < 0.42 || weatherRainIntensity > 0.45;
    const neonIntensity = lampsOn
      ? Math.max(0.45, Math.min(1.0, (1.0 - effectiveLight) * 1.1 + weatherRainIntensity * 0.35))
      : 0.0;

    let hh = "12";
    let mm = "00";
    let timeTag = "Real-Time";
    if (settings.timeMode === "MORNING") {
      hh = "07"; mm = "30"; timeTag = "Pagi";
    } else if (settings.timeMode === "AFTERNOON") {
      hh = "12"; mm = "30"; timeTag = "Siang";
    } else if (settings.timeMode === "EVENING") {
      hh = "17"; mm = "45"; timeTag = "Sore";
    } else if (settings.timeMode === "NIGHT") {
      hh = "22"; mm = "00"; timeTag = "Malam";
    } else {
      const now = new Date();
      hh = String(now.getHours()).padStart(2, "0");
      mm = String(now.getMinutes()).padStart(2, "0");
    }

    return {
      dayFactor,
      twilight,
      effectiveLight,
      darkness,
      lampsOn,
      neonIntensity,
      clockStr: `${hh}:${mm}`,
      timeTag,
    };
  }

  // =========================================================================
  // 3. PROCEDURAL AUDIO SYNTHESIZER (Web Audio API)
  // =========================================================================
  class SoundEngine {
    constructor() {
      this.ctx = null;
      this.masterCompressor = null;
      this.startingOsc = null;
      this.startingGain = null;
      this.idleOsc = null;
      this.idleSubOsc = null;
      this.engineFilter = null;
      this.turboOsc = null;
      this.turboGain = null;
      this.idleGain = null;
      this.bgmInterval = null;
      this.bgmStep = 0;
      this.activeHornNodes = [];
    }

    ensureContext() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) {
          this.ctx = new AudioCtx();
          const comp = this.ctx.createDynamicsCompressor();
          comp.threshold.value = -10;
          comp.knee.value = 12;
          comp.ratio.value = 6;
          comp.attack.value = 0.004;
          comp.release.value = 0.15;
          comp.connect(this.ctx.destination);
          this.masterCompressor = comp;
        }
      }
      if (this.ctx && this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {});
      }
    }

    getOut() {
      return this.masterCompressor || this.ctx.destination;
    }

    playUiClick() {
      if (!settings.sfxEnabled) return;
      this.ensureContext();
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(760, now + 0.045);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.14, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.055);
      osc.connect(gain).connect(this.getOut());
      osc.start(now);
      osc.stop(now + 0.06);
    }

    playEngineStart(vol = 0.85) {
      if (!settings.sfxEnabled) return;
      this.ensureContext();
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const sub = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = "sawtooth";
      sub.type = "triangle";
      osc.frequency.setValueAtTime(52, now);
      osc.frequency.exponentialRampToValueAtTime(148, now + 0.28);
      sub.frequency.setValueAtTime(26, now);
      sub.frequency.exponentialRampToValueAtTime(74, now + 0.28);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(vol, now + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.42);

      osc.connect(gain);
      sub.connect(gain);
      gain.connect(this.getOut());
      osc.start(now);
      sub.start(now);
      osc.stop(now + 0.44);
      sub.stop(now + 0.44);
    }

    startEngineStartingLoop(vol = 0.65) {
      if (!settings.sfxEnabled) return;
      this.ensureContext();
      if (!this.ctx) return;
      this.stopEngineStartingLoop();
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const filter = this.ctx.createBiquadFilter();
      const gain = this.ctx.createGain();
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(64, now);
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(290, now);
      gain.gain.setValueAtTime(vol, now);
      osc.connect(filter).connect(gain).connect(this.getOut());
      osc.start(now);
      this.startingOsc = osc;
      this.startingGain = gain;
    }

    stopEngineStartingLoop() {
      if (this.startingOsc) {
        try { this.startingOsc.stop(); } catch (_) {}
        this.startingOsc.disconnect();
        this.startingOsc = null;
      }
      if (this.startingGain) {
        this.startingGain.disconnect();
        this.startingGain = null;
      }
    }

    playEngineStop(vol = 0.80) {
      if (!settings.sfxEnabled) return;
      this.ensureContext();
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(118, now);
      osc.frequency.exponentialRampToValueAtTime(30, now + 0.48);
      gain.gain.setValueAtTime(vol, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.52);
      osc.connect(gain).connect(this.getOut());
      osc.start(now);
      osc.stop(now + 0.54);
    }

    playGearShiftClick(vol = 0.34, gearCode = "1") {
      if (!settings.sfxEnabled) return;
      this.ensureContext();
      if (!this.ctx) return;
      const now = this.ctx.currentTime;

      // Tahap 1: Klik pelepasan tuas dari gate lama (t = 0)
      const osc1 = this.ctx.createOscillator();
      const g1 = this.ctx.createGain();
      osc1.type = "triangle";
      osc1.frequency.setValueAtTime(340, now);
      osc1.frequency.exponentialRampToValueAtTime(125, now + 0.036);
      g1.gain.setValueAtTime(0.001, now);
      g1.gain.linearRampToValueAtTime(vol * 0.72, now + 0.006);
      g1.gain.exponentialRampToValueAtTime(0.0008, now + 0.04);
      osc1.connect(g1).connect(this.getOut());
      osc1.start(now);
      osc1.stop(now + 0.044);

      // Tahap 2: Hentakan sinkromes masuk ke gate gigi baru (t = 0.046s)
      const isRev = gearCode === "R";
      const isNeutral = gearCode === "N";
      const baseFreq = isRev ? 175 : isNeutral ? 225 : 205;
      const endFreq = isRev ? 54 : isNeutral ? 88 : 66;

      const osc2 = this.ctx.createOscillator();
      const sub2 = this.ctx.createOscillator();
      const g2 = this.ctx.createGain();
      osc2.type = "sawtooth";
      sub2.type = "sine";
      osc2.frequency.setValueAtTime(baseFreq, now + 0.046);
      osc2.frequency.exponentialRampToValueAtTime(endFreq, now + 0.115);
      sub2.frequency.setValueAtTime(baseFreq * 0.55, now + 0.046);
      sub2.frequency.exponentialRampToValueAtTime(endFreq * 0.5, now + 0.115);

      const lp = this.ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.setValueAtTime(780, now + 0.046);
      lp.frequency.exponentialRampToValueAtTime(220, now + 0.115);

      g2.gain.setValueAtTime(0.001, now + 0.046);
      g2.gain.linearRampToValueAtTime(vol, now + 0.054);
      g2.gain.exponentialRampToValueAtTime(0.0008, now + 0.125);

      osc2.connect(lp);
      sub2.connect(lp);
      lp.connect(g2).connect(this.getOut());
      osc2.start(now + 0.046);
      sub2.start(now + 0.046);
      osc2.stop(now + 0.13);
      sub2.stop(now + 0.13);
    }

    playGearGrind(vol = 0.30) {
      if (!settings.sfxEnabled) return;
      this.ensureContext();
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const mod = this.ctx.createOscillator();
      const modGain = this.ctx.createGain();
      const gain = this.ctx.createGain();

      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(145, now);
      osc.frequency.linearRampToValueAtTime(98, now + 0.16);

      mod.type = "square";
      mod.frequency.setValueAtTime(42, now);
      modGain.gain.setValueAtTime(55, now);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(vol, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.17);

      mod.connect(modGain).connect(osc.frequency);
      osc.connect(gain).connect(this.getOut());
      mod.start(now);
      osc.start(now);
      mod.stop(now + 0.175);
      osc.stop(now + 0.175);
    }

    playClutchPedal(isPressing, vol = 0.085) {
      if (!settings.sfxEnabled) return;
      this.ensureContext();
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(isPressing ? 115 : 82, now);
      osc.frequency.exponentialRampToValueAtTime(isPressing ? 64 : 138, now + 0.055);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(vol, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.06);
      osc.connect(gain).connect(this.getOut());
      osc.start(now);
      osc.stop(now + 0.065);
    }

    playAirBrakeRelease(intensity = 0.7) {
      if (!settings.sfxEnabled) return;
      this.ensureContext();
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      const dur = 0.24 + intensity * 0.14;
      const bufferSize = Math.max(1, Math.floor(this.ctx.sampleRate * dur));
      const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufferSize * 0.42));
      }
      const noise = this.ctx.createBufferSource();
      noise.buffer = buffer;

      const filter = this.ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.setValueAtTime(2250, now);
      filter.frequency.exponentialRampToValueAtTime(1050, now + dur);
      filter.Q.value = 1.5;

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.18 + intensity * 0.16, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + dur);

      noise.connect(filter).connect(gain).connect(this.getOut());
      noise.start(now);
      noise.stop(now + dur + 0.01);
    }

    playTurboBlowoff(boost = 0.6) {
      if (!settings.sfxEnabled) return;
      this.ensureContext();
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      const dur = 0.22;
      const bufferSize = Math.max(1, Math.floor(this.ctx.sampleRate * dur));
      const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        const flutter = 0.72 + 0.28 * Math.sin((i / this.ctx.sampleRate) * Math.PI * 52);
        data[i] = (Math.random() * 2 - 1) * flutter * Math.exp(-i / (bufferSize * 0.48));
      }
      const noise = this.ctx.createBufferSource();
      noise.buffer = buffer;

      const bp = this.ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.setValueAtTime(2600, now);
      bp.frequency.exponentialRampToValueAtTime(1150, now + dur);
      bp.Q.value = 2.4;

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.11 + boost * 0.12, now + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + dur);

      noise.connect(bp).connect(gain).connect(this.getOut());
      noise.start(now);
      noise.stop(now + dur + 0.01);
    }

    playCarHorn(vol = 0.78) {
      if (!settings.sfxEnabled) return;
      this.ensureContext();
      if (!this.ctx) return;
      this.stopCarHorn();
      const now = this.ctx.currentTime;
      const freqs = [293.66, 369.99];
      this.activeHornNodes = [];
      freqs.forEach((f) => {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(f, now);
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.linearRampToValueAtTime(vol * 0.52, now + 0.025);
        osc.connect(gain).connect(this.getOut());
        osc.start(now);
        this.activeHornNodes.push({ osc, gain });
      });
    }

    stopCarHorn() {
      if (!this.activeHornNodes || !this.ctx) return;
      const now = this.ctx.currentTime;
      this.activeHornNodes.forEach(({ osc, gain }) => {
        try {
          gain.gain.cancelScheduledValues(now);
          gain.gain.setValueAtTime(Math.max(0.0001, gain.gain.value), now);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.05);
          osc.stop(now + 0.06);
        } catch (_) {}
      });
      this.activeHornNodes = [];
    }

    playBoardingBell() {
      if (!settings.sfxEnabled) return;
      this.ensureContext();
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      [587.33, 880.0].forEach((freq, idx) => {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + idx * 0.11);
        gain.gain.setValueAtTime(0.001, now + idx * 0.11);
        gain.gain.linearRampToValueAtTime(0.22, now + idx * 0.11 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0008, now + idx * 0.11 + 0.35);
        osc.connect(gain).connect(this.getOut());
        osc.start(now + idx * 0.11);
        osc.stop(now + idx * 0.11 + 0.36);
      });
    }

    playPenaltySiren() {
      if (!settings.sfxEnabled) return;
      this.ensureContext();
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      [780, 520, 780].forEach((freq, idx) => {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = "square";
        osc.frequency.setValueAtTime(freq, now + idx * 0.12);
        gain.gain.setValueAtTime(0.001, now + idx * 0.12);
        gain.gain.linearRampToValueAtTime(0.24, now + idx * 0.12 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.12 + 0.11);
        osc.connect(gain).connect(this.getOut());
        osc.start(now + idx * 0.12);
        osc.stop(now + idx * 0.12 + 0.12);
      });
    }

    playThunder() {
      if (!settings.sfxEnabled) return;
      this.ensureContext();
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(62, now);
      osc.frequency.exponentialRampToValueAtTime(28, now + 0.9);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.18, now + 0.08);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.95);
      osc.connect(gain).connect(this.getOut());
      osc.start(now);
      osc.stop(now + 0.96);
    }

    playDoorToggle(isOpening) {
      if (!settings.sfxEnabled) return;
      this.ensureContext();
      if (!this.ctx) return;
      const now = this.ctx.currentTime;

      const dur = 0.34;
      const bufferSize = Math.floor(this.ctx.sampleRate * dur);
      const buffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufferSize * 0.45));
      }
      const noise = this.ctx.createBufferSource();
      noise.buffer = buffer;

      const filter = this.ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.setValueAtTime(isOpening ? 1680 : 1280, now);
      filter.frequency.exponentialRampToValueAtTime(isOpening ? 960 : 680, now + dur);
      filter.Q.value = 1.8;

      const nGain = this.ctx.createGain();
      nGain.gain.setValueAtTime(0.001, now);
      nGain.gain.linearRampToValueAtTime(0.22, now + 0.025);
      nGain.gain.exponentialRampToValueAtTime(0.001, now + dur);

      noise.connect(filter).connect(nGain).connect(this.getOut());
      noise.start(now);
      noise.stop(now + dur);

      const osc = this.ctx.createOscillator();
      const oGain = this.ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(isOpening ? 140 : 195, now + 0.18);
      osc.frequency.exponentialRampToValueAtTime(isOpening ? 225 : 85, now + 0.32);
      oGain.gain.setValueAtTime(0.001, now + 0.18);
      oGain.gain.linearRampToValueAtTime(0.16, now + 0.20);
      oGain.gain.exponentialRampToValueAtTime(0.001, now + 0.34);
      osc.connect(oGain).connect(this.getOut());
      osc.start(now + 0.18);
      osc.stop(now + 0.35);
    }

    updateRunningHum() {
      if (!this.ctx || ss || !settings.sfxEnabled || gameState !== "PLAYING") {
        if (this.idleGain && this.ctx) {
          this.idleGain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.05);
        }
        if (this.turboGain && this.ctx) {
          this.turboGain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.05);
        }
        return;
      }
      if (!this.idleOsc) {
        const osc = this.ctx.createOscillator();
        const subOsc = this.ctx.createOscillator();
        const filter = this.ctx.createBiquadFilter();
        const gain = this.ctx.createGain();

        osc.type = "sawtooth";
        osc.frequency.value = 46;
        subOsc.type = "triangle";
        subOsc.frequency.value = 23;

        filter.type = "lowpass";
        filter.frequency.value = 180;
        filter.Q.value = 1.6;
        gain.gain.value = 0.0001;

        osc.connect(filter);
        subOsc.connect(filter);
        filter.connect(gain).connect(this.getOut());

        // Layer Turbocharger Spool Whistle
        const tOsc = this.ctx.createOscillator();
        const tGain = this.ctx.createGain();
        tOsc.type = "sine";
        tOsc.frequency.value = 1150;
        tGain.gain.value = 0.0001;
        tOsc.connect(tGain).connect(this.getOut());

        osc.start();
        subOsc.start();
        tOsc.start();
        this.idleOsc = osc;
        this.idleSubOsc = subOsc;
        this.engineFilter = filter;
        this.idleGain = gain;
        this.turboOsc = tOsc;
        this.turboGain = tGain;
      }

      const rpmRatio = Math.max(0, Math.min(1, (engineRpm - 750) / 2450));
      const throttleBoost = gasPressed ? 1.0 : 0.0;
      const clutchPresence = koplingPressed ? 0.14 : 0.0;
      const loadFactor = Math.min(1, rpmRatio * 0.76 + throttleBoost * 0.24 + clutchPresence);

      const targetFreq = 50 + rpmRatio * 90 + (gasPressed ? 6 : 0);
      const targetCutoff = 285 + rpmRatio * 540 + throttleBoost * 310 + (koplingPressed ? 45 : 0);
      const targetVol = 0.42 + loadFactor * 0.44;

      this.idleOsc.frequency.setTargetAtTime(targetFreq, this.ctx.currentTime, 0.065);
      if (this.idleSubOsc) {
        this.idleSubOsc.frequency.setTargetAtTime(targetFreq * 0.5, this.ctx.currentTime, 0.065);
      }
      if (this.engineFilter) {
        this.engineFilter.frequency.setTargetAtTime(targetCutoff, this.ctx.currentTime, 0.075);
      }
      this.idleGain.gain.setTargetAtTime(targetVol, this.ctx.currentTime, 0.075);

      // Suara siulan turbocharger diesel saat akselerasi RPM menengah-tinggi
      const turboSpool = Math.max(0, (rpmRatio - 0.22) * (gasPressed ? 1.0 : 0.32));
      if (this.turboOsc && this.turboGain) {
        const turboFreq = 1150 + rpmRatio * 2150;
        const turboVol = Math.min(0.065, turboSpool * 0.068);
        this.turboOsc.frequency.setTargetAtTime(turboFreq, this.ctx.currentTime, 0.06);
        this.turboGain.gain.setTargetAtTime(Math.max(0.0001, turboVol), this.ctx.currentTime, 0.06);
      }
    }

    setBgmEnabled(enabled) {
      settings.bgmEnabled = enabled;
      saveSettings();
      if (enabled) {
        this.ensureContext();
        if (this.bgmInterval) return;
        const notes = [261.63, 329.63, 392.00, 329.63, 293.66, 349.23, 440.00, 392.00];
        this.bgmInterval = setInterval(() => {
          if (!this.ctx || !settings.bgmEnabled) return;
          const now = this.ctx.currentTime;
          const osc = this.ctx.createOscillator();
          const gain = this.ctx.createGain();
          osc.type = "sine";
          osc.frequency.setValueAtTime(notes[this.bgmStep % notes.length], now);
          gain.gain.setValueAtTime(0.0005, now);
          gain.gain.linearRampToValueAtTime(0.015, now + 0.04);
          gain.gain.exponentialRampToValueAtTime(0.0004, now + 0.28);
          osc.connect(gain).connect(this.getOut());
          osc.start(now);
          osc.stop(now + 0.3);
          this.bgmStep++;
        }, 340);
      } else {
        clearInterval(this.bgmInterval);
        this.bgmInterval = null;
      }
    }
  }

  const sfx = new SoundEngine();

  // =========================================================================
  // 4. REALISTIC 2D VECTOR ART RENDERERS (MOUNTAIN, VILLAGE, CITY & WHEELS)
  // =========================================================================
  const ASSET_DPR = Math.min(Math.max(window.devicePixelRatio || 1, 2), 3);
  function createOffscreen(w, h, drawFn, dprScale = ASSET_DPR) {
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w * dprScale));
    c.height = Math.max(1, Math.round(h * dprScale));
    c._logicalW = w;
    c._logicalH = h;
    const g = c.getContext("2d");
    g.scale(dprScale, dprScale);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = "high";
    drawFn(g, w, h);
    return c;
  }

  // --- ZONE 1: PEGUNUNGAN & HUTAN (FLAT 2D MINIMALIST) ---
  const farMountainTile = createOffscreen(1200, 260, (g, w, h) => {
    g.fillStyle = "#64748b";
    g.beginPath();
    g.moveTo(0, h);
    g.lineTo(0, h * 0.62);
    g.lineTo(150, h * 0.24);
    g.lineTo(310, h * 0.56);
    g.lineTo(490, h * 0.16);
    g.lineTo(690, h * 0.52);
    g.lineTo(870, h * 0.22);
    g.lineTo(1050, h * 0.54);
    g.lineTo(1200, h * 0.62);
    g.lineTo(1200, h);
    g.closePath();
    g.fill();

    // Sisi bayangan lereng gunung (flat 2-tone)
    g.fillStyle = "#475569";
    g.beginPath();
    g.moveTo(150, h * 0.24);
    g.lineTo(310, h * 0.56);
    g.lineTo(195, h * 0.56);
    g.closePath();
    g.fill();

    g.beginPath();
    g.moveTo(490, h * 0.16);
    g.lineTo(690, h * 0.52);
    g.lineTo(545, h * 0.52);
    g.closePath();
    g.fill();

    g.beginPath();
    g.moveTo(870, h * 0.22);
    g.lineTo(1050, h * 0.54);
    g.lineTo(920, h * 0.54);
    g.closePath();
    g.fill();
  });

  const nearHillTile = createOffscreen(1200, 220, (g, w, h) => {
    g.fillStyle = "#4d7c0f";
    g.beginPath();
    g.moveTo(0, h);
    g.lineTo(0, h * 0.58);
    g.bezierCurveTo(220, h * 0.34, 400, h * 0.62, 620, h * 0.46);
    g.bezierCurveTo(840, h * 0.30, 1040, h * 0.60, 1200, h * 0.58);
    g.lineTo(1200, h);
    g.closePath();
    g.fill();

    // Pohon cemara flat minimalis
    const treePositions = [80, 210, 340, 490, 620, 770, 910, 1060];
    treePositions.forEach((tx, idx) => {
      const ty = h * 0.54 + Math.sin(idx * 1.4) * 12;
      const scale = 0.85 + (idx % 3) * 0.14;
      g.save();
      g.translate(tx, ty);
      g.scale(scale, scale);

      g.fillStyle = "#3f6212";
      g.beginPath();
      g.moveTo(0, -34);
      g.lineTo(13, -6);
      g.lineTo(-13, -6);
      g.closePath();
      g.fill();

      g.fillStyle = "#65a30d";
      g.beginPath();
      g.moveTo(0, -34);
      g.lineTo(0, -6);
      g.lineTo(-13, -6);
      g.closePath();
      g.fill();

      g.restore();
    });
  });

  // --- ZONE 2: PEDESAAN (FLAT 2D MINIMALIST) ---
  const farVillageTile = createOffscreen(1200, 260, (g, w, h) => {
    g.fillStyle = "#64748b";
    g.beginPath();
    g.moveTo(0, h);
    g.lineTo(0, h * 0.66);
    g.bezierCurveTo(300, h * 0.48, 560, h * 0.68, 840, h * 0.50);
    g.bezierCurveTo(1020, h * 0.42, 1130, h * 0.60, 1200, h * 0.66);
    g.lineTo(1200, h);
    g.closePath();
    g.fill();
  });

  const nearVillageTile = createOffscreen(1200, 220, (g, w, h) => {
    g.fillStyle = "#84cc16";
    g.beginPath();
    g.moveTo(0, h);
    g.lineTo(0, h * 0.62);
    g.bezierCurveTo(300, h * 0.52, 600, h * 0.65, 900, h * 0.54);
    g.bezierCurveTo(1060, h * 0.48, 1140, h * 0.58, 1200, h * 0.62);
    g.lineTo(1200, h);
    g.closePath();
    g.fill();

    // Petak sawah datar minimalis
    g.fillStyle = "#65a30d";
    g.beginPath();
    g.moveTo(0, h);
    g.lineTo(0, h * 0.72);
    g.bezierCurveTo(400, h * 0.64, 800, h * 0.76, 1200, h * 0.68);
    g.lineTo(1200, h);
    g.closePath();
    g.fill();

    // Siluet rumah desa & pohon bulat datar
    const clusters = [140, 460, 790, 1060];
    clusters.forEach((cx, i) => {
      const baseY = h * 0.60 + (i % 2) * 6;
      for (let k = 0; k < 2; k++) {
        const hx = cx + k * 54;
        g.fillStyle = k === 0 ? "#fef3c7" : "#f1f5f9";
        g.fillRect(hx, baseY - 20, 38, 20);
        g.fillStyle = k === 0 ? "#c2410c" : "#b45309";
        g.beginPath();
        g.moveTo(hx - 4, baseY - 20);
        g.lineTo(hx + 19, baseY - 33);
        g.lineTo(hx + 42, baseY - 20);
        g.closePath();
        g.fill();
      }
      const tx = cx - 18;
      g.fillStyle = "#78350f";
      g.fillRect(tx - 2, baseY - 16, 4, 16);
      g.fillStyle = "#4d7c0f";
      g.beginPath();
      g.arc(tx, baseY - 24, 13, 0, Math.PI * 2);
      g.fill();
    });
  });

  // --- ZONE 3: PERKOTAAN (FLAT 2D MINIMALIST) ---
  const farCityTile = createOffscreen(1200, 260, (g, w, h) => {
    const towers = [
      { x: 24, w: 66, h: 150, c: "#475569" },
      { x: 102, w: 54, h: 118, c: "#64748b" },
      { x: 168, w: 80, h: 182, c: "#334155", spire: true },
      { x: 262, w: 62, h: 134, c: "#475569" },
      { x: 338, w: 88, h: 165, c: "#64748b" },
      { x: 440, w: 58, h: 110, c: "#475569" },
      { x: 512, w: 76, h: 192, c: "#334155", spire: true },
      { x: 602, w: 64, h: 138, c: "#64748b" },
      { x: 680, w: 84, h: 160, c: "#475569" },
      { x: 780, w: 56, h: 122, c: "#64748b" },
      { x: 850, w: 86, h: 178, c: "#334155", spire: true },
      { x: 950, w: 66, h: 136, c: "#475569" },
      { x: 1030, w: 78, h: 154, c: "#64748b" },
      { x: 1120, w: 62, h: 116, c: "#475569" },
    ];

    towers.forEach((t) => {
      const topY = h - t.h;
      g.fillStyle = t.c;
      g.fillRect(t.x, topY, t.w, t.h);

      g.fillStyle = "rgba(255, 255, 255, 0.08)";
      g.fillRect(t.x, topY, t.w * 0.35, t.h);

      if (t.spire) {
        g.fillStyle = "#94a3b8";
        g.fillRect(t.x + t.w / 2 - 1, topY - 22, 2, 22);
      }

      g.fillStyle = "rgba(254, 249, 195, 0.28)";
      for (let wy = topY + 16; wy < h - 40; wy += 16) {
        g.fillRect(t.x + 10, wy, t.w - 20, 4);
      }
    });
  });

  const nearCityTile = createOffscreen(1200, 220, (g, w, h) => {
    const blocks = [
      { x: 18, w: 108, h: 92, c: "#64748b", accent: "#38bdf8" },
      { x: 146, w: 94, h: 76, c: "#94a3b8", accent: "#fbbf24" },
      { x: 264, w: 128, h: 105, c: "#475569", accent: "#38bdf8" },
      { x: 422, w: 98, h: 80, c: "#64748b", accent: "#34d399" },
      { x: 546, w: 124, h: 100, c: "#475569", accent: "#38bdf8" },
      { x: 700, w: 96, h: 82, c: "#94a3b8", accent: "#fb923c" },
      { x: 824, w: 132, h: 108, c: "#475569", accent: "#38bdf8" },
      { x: 988, w: 104, h: 84, c: "#64748b", accent: "#facc15" },
      { x: 1110, w: 74, h: 74, c: "#94a3b8", accent: "#38bdf8" },
    ];

    blocks.forEach((b) => {
      const topY = h - b.h;
      g.fillStyle = b.c;
      g.fillRect(b.x, topY, b.w, b.h);
      g.fillStyle = b.accent;
      g.fillRect(b.x, topY, b.w, 5);
      g.fillStyle = "rgba(224, 242, 254, 0.55)";
      for (let wy = topY + 14; wy < h - 30; wy += 16) {
        g.fillRect(b.x + 12, wy, b.w - 24, 6);
      }
    });
  });

  // Flat 2D Minimalist Bus/Truck Wheel
  const wheelSprite = createOffscreen(180, 180, (g, w, h) => {
    const cx = w / 2;
    const cy = h / 2;
    const outerR = 82;
    const rimR = 48;

    g.fillStyle = "#1e293b";
    g.beginPath();
    g.arc(cx, cy, outerR, 0, Math.PI * 2);
    g.fill();

    g.fillStyle = "#e2e8f0";
    g.beginPath();
    g.arc(cx, cy, rimR, 0, Math.PI * 2);
    g.fill();

    g.fillStyle = "#94a3b8";
    g.beginPath();
    g.arc(cx, cy, 32, 0, Math.PI * 2);
    g.fill();

    g.fillStyle = "#1e293b";
    g.beginPath();
    g.arc(cx - 20, cy, 5.5, 0, Math.PI * 2);
    g.arc(cx + 20, cy, 5.5, 0, Math.PI * 2);
    g.fill();

    g.fillStyle = "#334155";
    g.beginPath();
    g.arc(cx, cy, 13, 0, Math.PI * 2);
    g.fill();
  });

  // Flat 2D Minimalist Car Wheel
  const carWheelSprite = createOffscreen(120, 120, (g, w, h) => {
    const cx = w / 2;
    const cy = h / 2;
    const outerR = 54;
    const rimR = 34;

    g.fillStyle = "#1e293b";
    g.beginPath();
    g.arc(cx, cy, outerR, 0, Math.PI * 2);
    g.fill();

    g.fillStyle = "#e2e8f0";
    g.beginPath();
    g.arc(cx, cy, rimR, 0, Math.PI * 2);
    g.fill();

    g.fillStyle = "#64748b";
    g.fillRect(cx - 3, cy - 26, 6, 52);
    g.fillRect(cx - 26, cy - 3, 52, 6);

    g.fillStyle = "#1e293b";
    g.beginPath();
    g.arc(cx, cy, 8, 0, Math.PI * 2);
    g.fill();
  });

  // Modern Indonesian High-Decker Coach (Flat 2D Minimalist, ground-anchored at y = 0)
  const BUS_SCALE = 0.30;
  const REAR_AXLE_X = -185 * BUS_SCALE;
  const FRONT_AXLE_X = 215 * BUS_SCALE;
  const WHEEL_RADIUS = 8.75 * 1.15;
  const ARCH_CENTER_Y = -33.5;
  const ARCH_RADIUS = 41.5;
  const ARCH_START_ANG = 0.331;

  function traceBusBodyPath(g) {
    g.beginPath();
    g.moveTo(-388, -22);
    g.lineTo(-396, -36);
    g.lineTo(-396, -184);
    g.quadraticCurveTo(-396, -206, -372, -206);
    g.lineTo(334, -206);
    g.quadraticCurveTo(366, -206, 378, -172);
    g.lineTo(395, -92);
    g.quadraticCurveTo(402, -52, 394, -22);
    g.lineTo(254, -20);
    g.arc(215, ARCH_CENTER_Y, ARCH_RADIUS, ARCH_START_ANG, Math.PI - ARCH_START_ANG, true);
    g.lineTo(-146, -20);
    g.arc(-185, ARCH_CENTER_Y, ARCH_RADIUS, ARCH_START_ANG, Math.PI - ARCH_START_ANG, true);
    g.lineTo(-388, -22);
    g.closePath();
  }

  // Pre-render bodi statis BMS Trans ke offscreen HiDPI canvas agar livery tajam & 60 FPS ringan
  const BUS_SPRITE_BOUNDS = { x: -425, y: -230, w: 855, h: 245 };
  function buildBusChassisSprite(lampsOnState) {
    return createOffscreen(BUS_SPRITE_BOUNDS.w, BUS_SPRITE_BOUNDS.h, (g) => {
      g.translate(-BUS_SPRITE_BOUNDS.x, -BUS_SPRITE_BOUNDS.y);
      const lampsOn = lampsOnState;


    // 1. Ruang roda datar gelap
    [-185, 215].forEach((ax) => {
      g.fillStyle = "#0f172a";
      g.beginPath();
      g.arc(ax, ARCH_CENTER_Y, ARCH_RADIUS, Math.PI * 0.92, Math.PI * 2.08, false);
      g.lineTo(ax + ARCH_RADIUS, -16);
      g.lineTo(ax - ARCH_RADIUS, -16);
      g.closePath();
      g.fill();
    });

    // 2. AC Atap Flat Minimalis
    g.fillStyle = "#f1f5f9";
    g.beginPath();
    g.roundRect(-105, -218, 250, 14, [6, 6, 0, 0]);
    g.fill();

    // Spoiler belakang datar
    g.fillStyle = "#881337";
    g.beginPath();
    g.moveTo(-396, -202);
    g.lineTo(-404, -211);
    g.lineTo(-372, -206);
    g.closePath();
    g.fill();

    // 3. Bodi Utama Merah Marun (model bodi disamakan dengan NPC)
    g.fillStyle = "#881337";
    traceBusBodyPath(g);
    g.fill();

    // 4. Livery Marun + Tulisan "BMS Trans" di Bodi Samping
    g.save();
    g.globalAlpha = 1.0;
    traceBusBodyPath(g);
    g.clip();
    g.fillStyle = "#881337";
    g.fillRect(-420, -225, 840, 235);

    g.fillStyle = "#9f1239";
    g.beginPath();
    g.moveTo(-405, -120);
    g.bezierCurveTo(-180, -102, 120, -84, 405, -74);
    g.lineTo(405, -36);
    g.lineTo(-405, -36);
    g.closePath();
    g.fill();

    g.fillStyle = "#facc15";
    g.fillRect(-410, -38, 820, 3);

    g.fillStyle = "#4c0519";
    g.fillRect(-410, -35, 820, 19);

    // Tulisan "BMS Trans" di sisi bodi bus
    g.save();
    g.translate(15, -72);
    g.rotate(0.03);
    g.font = "800 44px system-ui, -apple-system, sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillStyle = "#ffffff";
    g.fillText("BMS Trans", 0, 0);
    g.restore();

    g.restore();

    // 5. Kaca Samping Tanpa Garis Pembatas Hitam (selaras dengan kaca NPC)
    g.fillStyle = "#1e293b";
    g.beginPath();
    g.moveTo(-368, -184);
    g.lineTo(286, -184);
    g.lineTo(286, -110);
    g.lineTo(-368, -124);
    g.closePath();
    g.fill();

    // 6. Kaca Depan Panoramic & Papan Trayek
    g.fillStyle = "#1e293b";
    g.beginPath();
    g.moveTo(296, -186);
    g.lineTo(366, -186);
    g.quadraticCurveTo(378, -172, 392, -96);
    g.lineTo(296, -98);
    g.closePath();
    g.fill();

    // Papan Trayek Depan Flat (menyesuaikan siang/malam)
    g.fillStyle = lampsOn ? "#0f172a" : "#f8fafc";
    g.beginPath();
    g.roundRect(298, -152, 82, 11, 3);
    g.fill();

    g.fillStyle = lampsOn ? "#facc15" : "#0f172a";
    g.font = "700 7.5px system-ui, sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText("BMS TRANS", 339, -146.5);

    // Spion Tanduk Flat Minimalis
    g.strokeStyle = "#1e293b";
    g.lineWidth = 4;
    g.lineCap = "round";
    g.beginPath();
    g.moveTo(366, -172);
    g.quadraticCurveTo(405, -180, 412, -148);
    g.stroke();

    g.fillStyle = "#be123c";
    g.beginPath();
    g.roundRect(405, -154, 13, 32, 5);
    g.fill();

    });
  }
  const busChassisDaySprite = buildBusChassisSprite(false);
  const busChassisNightSprite = buildBusChassisSprite(true);

  function drawVectorBus(g, engineOn, braking, lampsOn, isReversing = false) {
    g.save();
    g.globalAlpha = 1.0;
    g.scale(BUS_SCALE, BUS_SCALE);

    const lightsActive = engineOn && lampsOn;
    const nightLightsActive = engineOn && lampsOn;

    const chassisSprite = lampsOn ? busChassisNightSprite : busChassisDaySprite;
    g.drawImage(
      chassisSprite,
      BUS_SPRITE_BOUNDS.x,
      BUS_SPRITE_BOUNDS.y,
      BUS_SPRITE_BOUNDS.w,
      BUS_SPRITE_BOUNDS.h
    );

    // 7. Headlight & Realistic Volumetric Light Cone
    g.fillStyle = "#0f172a";
    g.beginPath();
    g.roundRect(374, -60, 22, 20, 4);
    g.fill();

    g.fillStyle = lightsActive ? "#ffffff" : "#cbd5e1";
    g.beginPath();
    g.arc(389, -49, 5, 0, Math.PI * 2);
    g.fill();

    if (lightsActive) {
      g.save();
      g.globalCompositeOperation = "lighter";
      drawCachedGlow(g, 390, -49, 26, 26, "bus_head_halo", [
        [0, "rgba(255, 251, 235, 0.85)"],
        [1, "rgba(255, 251, 235, 0)"],
      ]);

      if (nightLightsActive) {
        drawCachedGlow(g, 392, -49, 64, 64, "bus_head_night", [
          [0, "rgba(254, 249, 195, 0.55)"],
          [0.45, "rgba(254, 249, 195, 0.20)"],
          [1, "rgba(254, 249, 195, 0)"],
        ]);
      }
      g.restore();
    }

    // 8. Taillight, Brake Light & Reverse Light Flat + Realistic Glow
    g.fillStyle = braking ? "#ff2a2a" : lightsActive ? "#f43f5e" : "#881337";
    g.beginPath();
    g.roundRect(-397, -78, 10, 36, 4);
    g.fill();

    if (isReversing && engineOn) {
      g.fillStyle = "#ffffff";
      g.beginPath();
      g.roundRect(-397, -40, 10, 9, 2);
      g.fill();
    }

    if (braking || lightsActive || (isReversing && engineOn)) {
      g.save();
      g.globalCompositeOperation = "lighter";
      if (braking || lightsActive) {
        const tailRadius = braking ? 36 : 18;
        drawCachedGlow(
          g,
          -394,
          -60,
          tailRadius,
          tailRadius,
          braking ? "tail_brake" : "tail_dim",
          braking
            ? [[0, "rgba(255, 42, 42, 0.72)"], [1, "rgba(244, 63, 94, 0)"]]
            : [[0, "rgba(244, 63, 94, 0.35)"], [1, "rgba(244, 63, 94, 0)"]]
        );
      }

      if (isReversing && engineOn) {
        drawCachedGlow(g, -395, -35, 24, 24, "bus_rev_glow", [
          [0, "rgba(255, 255, 255, 0.65)"],
          [0.5, "rgba(255, 255, 255, 0.22)"],
          [1, "rgba(255, 255, 255, 0)"],
        ]);
      }
      g.restore();
    }

    g.restore();
  }

  // =========================================================================
  // 5. FLAT 2D MINIMALIST NPC VEHICLE RENDERER + REALISTIC LIGHTS
  // =========================================================================
  const CAR_SCALE_BOOST = 1.14;

  const NPC_MODELS = [
    {
      type: "sedan",
      scale: CAR_SCALE_BOOST,
      halfLen: Math.round(46 * CAR_SCALE_BOOST),
      wheelR: 6.8 * CAR_SCALE_BOOST,
      axles: [-27, 28],
      colors: [
        { top: "#f1f5f9", mid: "#f1f5f9", bot: "#cbd5e1" },
        { top: "#ef4444", mid: "#ef4444", bot: "#b91c1c" },
        { top: "#3b82f6", mid: "#3b82f6", bot: "#1d4ed8" },
        { top: "#475569", mid: "#475569", bot: "#334155" },
      ],
    },
    {
      type: "mpv",
      scale: CAR_SCALE_BOOST,
      halfLen: Math.round(49 * CAR_SCALE_BOOST),
      wheelR: 7.0 * CAR_SCALE_BOOST,
      axles: [-29, 29],
      colors: [
        { top: "#ffffff", mid: "#ffffff", bot: "#e2e8f0" },
        { top: "#f59e0b", mid: "#f59e0b", bot: "#d97706" },
        { top: "#94a3b8", mid: "#94a3b8", bot: "#64748b" },
      ],
    },
    {
      type: "suv",
      scale: CAR_SCALE_BOOST,
      halfLen: Math.round(51 * CAR_SCALE_BOOST),
      wheelR: 7.8 * CAR_SCALE_BOOST,
      axles: [-30, 30],
      colors: [
        { top: "#334155", mid: "#334155", bot: "#1e293b" },
        { top: "#16a34a", mid: "#16a34a", bot: "#15803d" },
        { top: "#ea580c", mid: "#ea580c", bot: "#c2410c" },
      ],
    },
    {
      type: "truck",
      scale: 1.0,
      halfLen: 119,
      wheelR: 10.0,
      axles: [-82, -58, 82],
      colors: [
        { top: "#eab308", mid: "#eab308", bot: "#ca8a04", boxTop: "#f8fafc", boxBot: "#cbd5e1", stripe: "#0284c7" },
        { top: "#dc2626", mid: "#dc2626", bot: "#b91c1c", boxTop: "#f1f5f9", boxBot: "#cbd5e1", stripe: "#dc2626" },
        { top: "#0284c7", mid: "#0284c7", bot: "#0369a1", boxTop: "#ffffff", boxBot: "#e2e8f0", stripe: "#f59e0b" },
      ],
    },
    {
      type: "motorcycle",
      scale: 1.0,
      halfLen: 22,
      wheelR: 5.4,
      axles: [-12, 12],
      colors: [
        { top: "#f8fafc", mid: "#f8fafc", bot: "#cbd5e1", jacket: "#0284c7", helmet: "#f8fafc" },
        { top: "#ef4444", mid: "#ef4444", bot: "#b91c1c", jacket: "#334155", helmet: "#ef4444" },
        { top: "#1e293b", mid: "#1e293b", bot: "#0f172a", jacket: "#10b981", helmet: "#facc15" },
      ],
    },
    {
      type: "bus",
      scale: BUS_SCALE,
      halfLen: Math.round(396 * BUS_SCALE),
      wheelR: WHEEL_RADIUS,
      axles: [-185, 215],
      colors: [
        { top: "#f8fafc", mid: "#f8fafc", bot: "#cbd5e1", skirt: "#cbd5e1" },
        { top: "#0284c7", mid: "#0284c7", bot: "#0369a1", skirt: "#0369a1" },
        { top: "#eab308", mid: "#eab308", bot: "#ca8a04", skirt: "#ca8a04" },
        { top: "#16a34a", mid: "#16a34a", bot: "#15803d", skirt: "#15803d" },
        { top: "#dc2626", mid: "#dc2626", bot: "#b91c1c", skirt: "#b91c1c" },
      ],
    },
  ];

  function drawNpcVehicle(g, car, lampsOn) {
    const m = car.model;
    const pal = car.palette;
    const blinkOn = Math.floor(simTime * 7) % 2 === 0;

    g.save();
    g.translate(car.x, car.y);
    g.rotate(car.angle + car.laneTilt * car.dir);
    if (car.dir === -1) {
      g.scale(-1, 1);
    }

    // Contact shadow lembut
    g.fillStyle = "rgba(15, 23, 42, 0.28)";
    g.beginPath();
    g.ellipse(0, 0, m.halfLen + 2, m.type === "truck" ? 3.5 : 2.5, 0, 0, Math.PI * 2);
    g.fill();

    // Suspension pitch
    g.save();
    g.translate(0, -m.wheelR);
    g.rotate(car.pitch);
    g.translate(0, m.wheelR);

    if (m.type === "bus") {
      const s = m.scale || BUS_SCALE;
      g.save();
      g.scale(s, s);

      [-185, 215].forEach((ax) => {
        g.fillStyle = "#0f172a";
        g.beginPath();
        g.arc(ax, ARCH_CENTER_Y, ARCH_RADIUS, Math.PI * 0.92, Math.PI * 2.08, false);
        g.lineTo(ax + ARCH_RADIUS, -16);
        g.lineTo(ax - ARCH_RADIUS, -16);
        g.closePath();
        g.fill();
      });

      g.fillStyle = pal.mid;
      g.beginPath();
      g.roundRect(-105, -216, 245, 12, [5, 5, 0, 0]);
      g.fill();

      traceBusBodyPath(g);
      g.fill();

      g.save();
      traceBusBodyPath(g);
      g.clip();
      g.fillStyle = pal.skirt || pal.bot;
      g.fillRect(-410, -34, 820, 18);
      g.restore();

      g.fillStyle = "#1e293b";
      g.beginPath();
      g.moveTo(-368, -184);
      g.lineTo(286, -184);
      g.lineTo(286, -110);
      g.lineTo(-368, -124);
      g.closePath();
      g.fill();

      g.beginPath();
      g.moveTo(296, -186);
      g.lineTo(366, -186);
      g.quadraticCurveTo(378, -172, 392, -96);
      g.lineTo(296, -98);
      g.closePath();
      g.fill();

      g.fillStyle = lampsOn ? "#ffffff" : "#cbd5e1";
      g.beginPath();
      g.arc(389, -49, 5, 0, Math.PI * 2);
      g.fill();

      if (lampsOn) {
        g.save();
        g.globalCompositeOperation = "lighter";
        drawCachedGlow(g, 391, -49, 44, 44, "npc_head_warm", [
          [0, "rgba(254, 249, 195, 0.72)"],
          [0.45, "rgba(254, 249, 195, 0.24)"],
          [1, "rgba(254, 249, 195, 0)"],
        ]);
        g.restore();
      }

      g.fillStyle = car.braking ? "#ff2a2a" : lampsOn ? "#f43f5e" : "#991b1b";
      g.beginPath();
      g.roundRect(-397, -76, 10, 34, 4);
      g.fill();

      if (car.braking || lampsOn) {
        g.save();
        g.globalCompositeOperation = "lighter";
        const r = car.braking ? 28 : 16;
        drawCachedGlow(
          g,
          -395,
          -59,
          r,
          r,
          car.braking ? "npc_tail_brake" : "npc_tail_dim",
          car.braking
            ? [[0, "rgba(255, 42, 42, 0.68)"], [1, "rgba(244, 63, 94, 0)"]]
            : [[0, "rgba(244, 63, 94, 0.34)"], [1, "rgba(244, 63, 94, 0)"]]
        );
        g.restore();
      }

      g.restore();
    } else if (m.type === "motorcycle") {
      g.fillStyle = pal.mid;
      g.beginPath();
      g.roundRect(-13, -12, 26, 6, 3);
      g.fill();

      g.fillStyle = "#334155";
      g.fillRect(6, -18, 2.5, 7);

      g.fillStyle = pal.jacket || "#0284c7";
      g.beginPath();
      g.roundRect(-6, -24, 9, 12, 3.5);
      g.fill();

      g.fillStyle = pal.helmet || "#f8fafc";
      g.beginPath();
      g.arc(-1, -28, 4.5, 0, Math.PI * 2);
      g.fill();

      g.fillStyle = "#fef9c3";
      g.beginPath();
      g.arc(13, -10, 1.8, 0, Math.PI * 2);
      g.fill();

      if (lampsOn) {
        g.save();
        g.globalCompositeOperation = "lighter";
        drawCachedGlow(g, 13, -10, 13, 13, "npc_head_warm", [
          [0, "rgba(254, 249, 195, 0.72)"],
          [0.45, "rgba(254, 249, 195, 0.24)"],
          [1, "rgba(254, 249, 195, 0)"],
        ]);
        g.restore();
      }

      g.fillStyle = car.braking ? "#ff2a2a" : lampsOn ? "#f43f5e" : "#b91c1c";
      g.beginPath();
      g.arc(-13, -10, 1.8, 0, Math.PI * 2);
      g.fill();
    } else if (m.type === "truck") {
      const archR = m.wheelR + 2.4;
      m.axles.forEach((ax) => {
        g.fillStyle = "#0f172a";
        g.beginPath();
        g.arc(ax, -m.wheelR, archR, Math.PI * 0.94, Math.PI * 2.06, false);
        g.fill();
      });

      g.fillStyle = "#334155";
      g.fillRect(-115, -17, 226, 7);

      const boxX = -118;
      const boxW = 162;
      const boxTop = -64;
      const boxH = 47;
      g.fillStyle = pal.boxTop || "#f8fafc";
      g.beginPath();
      g.roundRect(boxX, boxTop, boxW, boxH, 3);
      g.fill();

      g.fillStyle = pal.stripe || "#0284c7";
      g.fillRect(boxX, -38, boxW, 5);

      g.fillStyle = pal.mid;
      g.beginPath();
      g.moveTo(48, -11);
      g.lineTo(48, -58);
      g.quadraticCurveTo(48, -62, 54, -62);
      g.lineTo(106, -62);
      g.quadraticCurveTo(112, -62, 114, -52);
      g.lineTo(118, -30);
      g.lineTo(118, -10);
      g.lineTo(96, -10);
      g.arc(82, -m.wheelR, archR, 0, Math.PI, true);
      g.lineTo(48, -11);
      g.closePath();
      g.fill();

      g.fillStyle = "#1e293b";
      g.beginPath();
      g.moveTo(68, -55);
      g.lineTo(106, -55);
      g.lineTo(110, -32);
      g.lineTo(68, -34);
      g.closePath();
      g.fill();

      const hx = 117;
      g.fillStyle = "#fef9c3";
      g.beginPath();
      g.roundRect(hx - 3, -14, 4.5, 4, 1.5);
      g.fill();

      if (lampsOn) {
        g.save();
        g.globalCompositeOperation = "lighter";
        drawCachedGlow(g, hx - 1, -12, 18, 18, "npc_head_warm", [
          [0, "rgba(254, 249, 195, 0.72)"],
          [0.45, "rgba(254, 249, 195, 0.24)"],
          [1, "rgba(254, 249, 195, 0)"],
        ]);
        g.restore();
      }

      const tx = -118;
      g.fillStyle = car.braking ? "#ff2a2a" : lampsOn ? "#f43f5e" : "#991b1b";
      g.beginPath();
      g.roundRect(tx - 1, -17, 3.5, 7.5, 1.5);
      g.fill();

      if (car.braking || lampsOn) {
        g.save();
        g.globalCompositeOperation = "lighter";
        const r = car.braking ? 16 : 10;
        drawCachedGlow(
          g,
          tx,
          -13,
          r,
          r,
          car.braking ? "npc_tail_brake" : "npc_tail_dim",
          car.braking
            ? [[0, "rgba(255, 42, 42, 0.68)"], [1, "rgba(244, 63, 94, 0)"]]
            : [[0, "rgba(244, 63, 94, 0.34)"], [1, "rgba(244, 63, 94, 0)"]]
        );
        g.restore();
      }

      if (car.blinking && blinkOn) {
        g.fillStyle = "#fbbf24";
        g.beginPath();
        g.arc(hx - 4, -10, 2.5, 0, Math.PI * 2);
        g.arc(tx + 2, -11, 2.5, 0, Math.PI * 2);
        g.fill();
      }
    } else {
      const s = m.scale || 1.0;
      g.save();
      g.scale(s, s);

      const baseWheelR = m.wheelR / s;
      const baseHalfLen = m.halfLen / s;

      m.axles.forEach((ax) => {
        g.fillStyle = "#0f172a";
        g.beginPath();
        g.arc(ax, -baseWheelR, baseWheelR + 1.8, Math.PI, 0, false);
        g.fill();
      });

      g.fillStyle = pal.mid;
      if (m.type === "sedan") {
        g.beginPath();
        g.moveTo(-45, -6);
        g.lineTo(-46, -15);
        g.lineTo(-34, -17);
        g.lineTo(-18, -26);
        g.lineTo(10, -26);
        g.lineTo(27, -17);
        g.lineTo(44, -14);
        g.quadraticCurveTo(47, -10, 45, -6);
        g.closePath();
        g.fill();

        g.fillStyle = "#1e293b";
        g.beginPath();
        g.moveTo(-29, -17);
        g.lineTo(-16, -24);
        g.lineTo(8, -24);
        g.lineTo(23, -17);
        g.closePath();
        g.fill();
      } else if (m.type === "mpv") {
        g.beginPath();
        g.moveTo(-48, -6);
        g.lineTo(-49, -19);
        g.lineTo(-43, -29);
        g.lineTo(14, -29);
        g.lineTo(31, -18);
        g.lineTo(47, -15);
        g.quadraticCurveTo(50, -10, 48, -6);
        g.closePath();
        g.fill();

        g.fillStyle = "#1e293b";
        g.beginPath();
        g.moveTo(-43, -19);
        g.lineTo(-39, -27);
        g.lineTo(12, -27);
        g.lineTo(27, -18);
        g.closePath();
        g.fill();
      } else {
        g.beginPath();
        g.moveTo(-50, -7);
        g.lineTo(-51, -21);
        g.lineTo(-44, -31);
        g.lineTo(15, -31);
        g.lineTo(31, -19);
        g.lineTo(49, -16);
        g.quadraticCurveTo(52, -11, 50, -7);
        g.closePath();
        g.fill();

        g.fillStyle = "#1e293b";
        g.beginPath();
        g.moveTo(-44, -20);
        g.lineTo(-40, -29);
        g.lineTo(13, -29);
        g.lineTo(27, -19);
        g.closePath();
        g.fill();
      }

      const hx = baseHalfLen - 2;
      g.fillStyle = "#fef9c3";
      g.beginPath();
      g.ellipse(hx, -11.5, 2.2, 1.8, 0, 0, Math.PI * 2);
      g.fill();

      if (lampsOn) {
        g.save();
        g.globalCompositeOperation = "lighter";
        drawCachedGlow(g, hx, -11.5, 14, 14, "npc_head_warm", [
          [0, "rgba(254, 249, 195, 0.72)"],
          [0.45, "rgba(254, 249, 195, 0.24)"],
          [1, "rgba(254, 249, 195, 0)"],
        ]);
        g.restore();
      }

      const tx = -baseHalfLen + 1;
      g.fillStyle = car.braking ? "#ff2a2a" : lampsOn ? "#f43f5e" : "#991b1b";
      g.beginPath();
      g.roundRect(tx - 1, -14.5, 3, 5, 1.5);
      g.fill();

      if (car.braking || lampsOn) {
        g.save();
        g.globalCompositeOperation = "lighter";
        const r = car.braking ? 13 : 8;
        drawCachedGlow(
          g,
          tx,
          -12,
          r,
          r,
          car.braking ? "npc_tail_brake" : "npc_tail_dim",
          car.braking
            ? [[0, "rgba(255, 42, 42, 0.68)"], [1, "rgba(244, 63, 94, 0)"]]
            : [[0, "rgba(244, 63, 94, 0.34)"], [1, "rgba(244, 63, 94, 0)"]]
        );
        g.restore();
      }

      if (car.blinking && blinkOn) {
        g.fillStyle = "#fbbf24";
        g.beginPath();
        g.arc(hx - 4, -9.5, 2.2, 0, Math.PI * 2);
        g.arc(tx + 2, -9.5, 2.2, 0, Math.PI * 2);
        g.fill();
      }

      g.restore();
    }

    g.restore();

    const s = m.scale || 1.0;
    const wSize = m.wheelR * 2;
    const spriteToUse = m.type === "truck" ? wheelSprite : carWheelSprite;
    m.axles.forEach((ax) => {
      const worldAx = ax * s;
      g.save();
      g.translate(worldAx, -m.wheelR);
      g.rotate(car.wheelAngle);
      g.drawImage(spriteToUse, -m.wheelR, -m.wheelR, wSize, wSize);
      g.restore();
    });

    g.restore();
  }

  // =========================================================================
  // 6. UNLIMITED PROCEDURAL ROAD, BIOMES, HALTE, LAMPU MERAH & ZEBRA CROSS
  // =========================================================================
  const START_X = 1700;
  const ZONE_LENGTH = 7500;
  const TRANSITION_FRAC = 0.25;

  const LEFT_LANE_OFFSETS = [-48, -22];
  const RIGHT_LANE_OFFSETS = [30, 8];

  function smoothstep(t) {
    const c = Math.max(0, Math.min(1, t));
    return c * c * (3 - 2 * c);
  }

  function lerpRgb(c1, c2, t) {
    const r = Math.round(c1[0] + (c2[0] - c1[0]) * t);
    const g = Math.round(c1[1] + (c2[1] - c1[1]) * t);
    const b = Math.round(c1[2] + (c2[2] - c1[2]) * t);
    return `rgb(${r}, ${g}, ${b})`;
  }

  function getZoneBlend(wx) {
    const rel = wx - (START_X - 800);
    const exactZone = rel / ZONE_LENGTH;
    const baseIdx = Math.floor(exactZone);
    const frac = exactZone - baseIdx;
    const zoneA = ((baseIdx % 3) + 3) % 3;
    const zoneB = (((baseIdx + 1) % 3) + 3) % 3;
    const transStart = 1.0 - TRANSITION_FRAC;
    const t = frac > transStart ? smoothstep((frac - transStart) / TRANSITION_FRAC) : 0;
    return { zoneA, zoneB, t };
  }

  const ZONE_NAMES = ["Pegunungan & Hutan", "Pedesaan", "Perkotaan"];
  const ZONE_SHORT_NAMES = ["Gunung", "Desa", "Kota"];

  function getZoneLabel(wx, compact = false) {
    const { zoneA, zoneB, t } = getZoneBlend(wx);
    const names = compact ? ZONE_SHORT_NAMES : ZONE_NAMES;
    if (t > 0.18 && t < 0.82) {
      return `${names[zoneA]} → ${names[zoneB]}`;
    }
    return t >= 0.5 ? names[zoneB] : names[zoneA];
  }

  function getTerrainY(wx) {
    const dist = wx - START_X;
    const absD = Math.abs(dist);
    const blend = Math.min(1, Math.pow(Math.max(0, absD - 500) / 1400, 1.5));
    const wave =
      Math.sin(dist * 0.00042) * 145 +
      Math.sin(dist * 0.00105) * 52;
    return 115 + blend * wave;
  }

  function getRoadAtX(wx, laneOffset = LEFT_LANE_OFFSETS[0]) {
    const delta = 8;
    const y1 = getTerrainY(wx - delta);
    const y2 = getTerrainY(wx + delta);
    const yCenter = getTerrainY(wx);
    const angle = Math.atan2(y2 - y1, delta * 2);
    return { y: yCenter + laneOffset, angle, rawY: yCenter };
  }

  const BIOME_PALETTES = [
    { top: [77, 124, 15], body: [54, 83, 20] },
    { top: [101, 163, 13], body: [63, 98, 18] },
    { top: [100, 116, 139], body: [51, 65, 85] },
  ];

  function getBiomeColors(wx) {
    const { zoneA, zoneB, t } = getZoneBlend(wx);
    const pA = BIOME_PALETTES[zoneA];
    const pB = BIOME_PALETTES[zoneB];
    return {
      shoulderTop: lerpRgb(pA.top, pB.top, t),
      shoulderBody: lerpRgb(pA.body, pB.body, t),
    };
  }

  function hashSeed(n) {
    const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
    return x - Math.floor(x);
  }

  // =========================================================================
  // 6B. HALTE BUS KABUPATEN BANYUMAS & GARASI PEKUNCEN
  // =========================================================================
  const BANYUMAS_STOPS = [
    { stopName: "Halte Pekuncen", region: "Pekuncen" },
    { stopName: "Halte Ajibarang", region: "Ajibarang" },
    { stopName: "Halte Karanglewas", region: "Karanglewas" },
    { stopName: "Halte Kebondalem", region: "Kebondalem" },
    { stopName: "Halte Pasar Wage", region: "Pasar Wage" },
    { stopName: "Halte Baturaden", region: "Baturaden" },
    { stopName: "Halte Notog", region: "Notog" },
    { stopName: "Halte Cilongok", region: "Cilongok" },
    { stopName: "Halte Sokaraja", region: "Sokaraja" },
    { stopName: "Halte Patikraja", region: "Patikraja" },
    { stopName: "Halte Rawalo", region: "Rawalo" },
    { stopName: "Halte Sumpiuh", region: "Sumpiuh" },
  ];

  const busStops = [];

  function resetBusStops() {
    busStops.length = 0;
    busStops.push({
      id: 0,
      x: START_X + 1250,
      name: BANYUMAS_STOPS[0].stopName,
      region: BANYUMAS_STOPS[0].region,
      waitCount: 4,
      served: false,
      dropOffCount: 0,
    });
    ensureBusStopsUpTo(START_X + 40000);
  }

  function ensureBusStopsUpTo(targetX) {
    while (busStops[busStops.length - 1].x < targetX + 30000) {
      const prev = busStops[busStops.length - 1];
      const nextId = prev.id + 1;
      const distKm = 5.0 + hashSeed(nextId * 31 + 7) * 5.0;
      const nextX = prev.x + Math.round(distKm * PX_PER_KM);
      const waitCount = 2 + Math.floor(hashSeed(nextId * 19 + 3) * 5);
      const st = BANYUMAS_STOPS[nextId % BANYUMAS_STOPS.length];
      busStops.push({
        id: nextId,
        x: nextX,
        name: st.stopName,
        region: st.region,
        waitCount,
        served: false,
      });
    }
  }
  resetBusStops();

  const bus = {
    x: START_X,
    y: 67,
    angle: 0,
    pitch: 0,
    rearAngle: 0,
    frontAngle: 0,
    halfLen: 118,
  };

  function getCurrentRegionLabel(wx) {
    if (wx <= START_X + 260) return "Pekuncen";
    ensureBusStopsUpTo(wx + 30000);
    let activeRegion = "Pekuncen";
    for (let i = 0; i < busStops.length; i++) {
      const st = busStops[i];
      if (wx >= st.x - 160) {
        activeRegion = st.region;
      } else {
        break;
      }
    }
    return activeRegion;
  }

  function drawPekuncenGarage(camX, viewW, lampsOn) {
    const gx = START_X - 160;
    if (gx < camX - 420 || gx > camX + viewW + 420) return;

    const bayRoad = getRoadAtX(START_X, LEFT_LANE_OFFSETS[0]);
    ctx.save();
    ctx.translate(START_X, bayRoad.y);
    ctx.rotate(bayRoad.angle);
    ctx.strokeStyle = "rgba(250, 204, 21, 0.85)";
    ctx.lineWidth = 2;
    ctx.setLineDash([10, 7]);
    ctx.strokeRect(-145, -10, 290, 22);
    ctx.setLineDash([]);
    ctx.fillStyle = "rgba(250, 204, 21, 0.45)";
    ctx.font = "600 8.5px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("AREA PARKIR GARASI • PEKUNCEN", 0, 1);
    ctx.restore();

    const gRoad = getRoadAtX(gx, -68);
    ctx.save();
    ctx.translate(gx, gRoad.y);
    ctx.rotate(gRoad.angle * 0.45);

    if (lampsOn) {
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      drawCachedGlow(ctx, 0, -35, 145, 145, "garage_glow", [
        [0, "rgba(254, 249, 195, 0.28)"],
        [1, "rgba(254, 249, 195, 0)"],
      ]);
      ctx.restore();
    }

    // Lantai & bangunan garasi flat 2D minimalis
    ctx.fillStyle = "#64748b";
    ctx.fillRect(-135, -6, 270, 8);

    ctx.fillStyle = "#334155";
    ctx.fillRect(-118, -74, 236, 68);

    // Atap kanopi merah BMS Trans datar
    ctx.fillStyle = "#dc2626";
    ctx.beginPath();
    ctx.moveTo(-132, -74);
    ctx.lineTo(0, -95);
    ctx.lineTo(132, -74);
    ctx.closePath();
    ctx.fill();

    // Papan nama Garasi Pekuncen datar
    ctx.fillStyle = "#0f172a";
    ctx.beginPath();
    ctx.roundRect(-104, -68, 208, 20, 4);
    ctx.fill();

    ctx.fillStyle = "#facc15";
    ctx.font = "600 8.5px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("GARASI BMS TRANS • PEKUNCEN", 0, -58);

    // Pintu workshop & jendela flat
    ctx.fillStyle = "#475569";
    ctx.fillRect(-88, -40, 68, 34);
    ctx.fillStyle = "#64748b";
    for (let py = -35; py <= -12; py += 7) {
      ctx.fillRect(-85, py, 62, 3.5);
    }

    ctx.fillStyle = lampsOn ? "#fef08a" : "#bae6fd";
    ctx.fillRect(-4, -38, 36, 18);
    ctx.fillRect(44, -38, 48, 28);

    ctx.restore();
  }

  // Karakter NPC Orang Flat 2D Minimalis
  function drawFlatPerson(g, x, y, shirtColor, stride = 0, waveArm = 0) {
    g.save();
    g.translate(x, y);

    g.fillStyle = "rgba(15, 23, 42, 0.24)";
    g.beginPath();
    g.ellipse(0, 0, 5, 1.8, 0, 0, Math.PI * 2);
    g.fill();

    g.strokeStyle = "#334155";
    g.lineWidth = 2.4;
    g.lineCap = "round";
    g.beginPath();
    g.moveTo(-1.2, -11);
    g.lineTo(-1.2 + stride, -1.2);
    g.moveTo(1.2, -11);
    g.lineTo(1.2 - stride, -1.2);
    g.stroke();

    g.fillStyle = shirtColor;
    g.beginPath();
    g.roundRect(-4.2, -23, 8.4, 12.5, 4);
    g.fill();

    if (waveArm !== 0) {
      g.strokeStyle = shirtColor;
      g.lineWidth = 2.4;
      g.beginPath();
      g.moveTo(3.5, -20);
      g.lineTo(8, -25 + waveArm);
      g.stroke();
    }

    g.fillStyle = "#fde68a";
    g.beginPath();
    g.arc(0, -27.5, 3.6, 0, Math.PI * 2);
    g.fill();

    g.restore();
  }

  function drawSidewalkPedestrians(camX, viewW) {
    const step = 460;
    const firstSlot = Math.floor((camX - 240) / step);
    const lastSlot = Math.ceil((camX + viewW + 240) / step);
    const shirtPalette = ["#38bdf8", "#fb7185", "#a78bfa", "#34d399", "#fbbf24", "#f97316"];

    for (let slot = firstSlot; slot <= lastSlot; slot++) {
      const seedA = hashSeed(slot * 17 + 5);
      if (seedA < 0.22) continue;

      const baseX = slot * step + 110 + hashSeed(slot * 29 + 11) * 180;
      const walkDir = hashSeed(slot * 37 + 3) < 0.5 ? 1 : -1;
      const walkSpan = 75;
      const px = baseX + Math.sin(simTime * (0.65 + hashSeed(slot * 13 + 7) * 0.45) + slot) * walkSpan;
      if (px < camX - 80 || px > camX + viewW + 80) continue;

      const roadInfo = getRoadAtX(px, -66);
      const colorIdx = Math.abs(slot) % shirtPalette.length;
      const stride = Math.sin(simTime * 8.5 + slot * 1.7) * 2.6;

      ctx.save();
      ctx.translate(px, roadInfo.y);
      ctx.rotate(roadInfo.angle);
      if (walkDir === -1) ctx.scale(-1, 1);
      drawFlatPerson(ctx, 0, 0, shirtPalette[colorIdx], stride, 0);
      ctx.restore();
    }
  }

  function getNextUnservedStop() {
    ensureBusStopsUpTo(bus.x + 30000);
    for (let i = 0; i < busStops.length; i++) {
      if (!busStops[i].served && busStops[i].x >= bus.x - 140) {
        return busStops[i];
      }
    }
    return busStops[busStops.length - 1];
  }

  // =========================================================================
  // 6C. LAMPU MERAH (TRAFFIC LIGHTS) & ZEBRA CROSS + PENYEBERANG JALAN
  // =========================================================================
  const TRAFFIC_LIGHT_INTERVAL = 4200;
  const FIRST_TRAFFIC_LIGHT_X = START_X + 2600;
  const violatedTrafficLights = new Set();

  function isNearAnyBusStop(wx, minGap = 420) {
    for (let i = 0; i < busStops.length; i++) {
      if (Math.abs(busStops[i].x - wx) < minGap) return true;
    }
    return false;
  }

  // =========================================================================
  // 6B-2. STASIUN PENGISIAN BAHAN BAKAR UMUM (SPBU) & MEKANISME ISI BBM
  // =========================================================================
  const SPBU_INTERVAL = 16500;
  const FIRST_SPBU_X = START_X + 3400;

  function getGasStationAtSlot(slotIdx) {
    if (slotIdx < 0) return null;
    const x = FIRST_SPBU_X + slotIdx * SPBU_INTERVAL;
    if (isNearAnyBusStop(x, 460)) return null;
    const modTl = (((x - FIRST_TRAFFIC_LIGHT_X) % TRAFFIC_LIGHT_INTERVAL) + TRAFFIC_LIGHT_INTERVAL) % TRAFFIC_LIGHT_INTERVAL;
    if (modTl < 320 || modTl > TRAFFIC_LIGHT_INTERVAL - 320) return null;
    return {
      id: slotIdx,
      x,
      name: `SPBU BMS ${slotIdx + 1}`,
    };
  }

  function isNearAnyGasStation(wx, minGap = 250) {
    const approxSlot = Math.round((wx - FIRST_SPBU_X) / SPBU_INTERVAL);
    for (let s = approxSlot - 1; s <= approxSlot + 1; s++) {
      const spbu = getGasStationAtSlot(s);
      if (spbu && Math.abs(spbu.x - wx) < minGap) return true;
    }
    return false;
  }

  function getNearestUpcomingSpbu(wx) {
    const startSlot = Math.max(0, Math.floor((wx - 200 - FIRST_SPBU_X) / SPBU_INTERVAL));
    for (let s = startSlot; s <= startSlot + 4; s++) {
      const spbu = getGasStationAtSlot(s);
      if (spbu && spbu.x >= wx - 135) return spbu;
    }
    return null;
  }

  function drawGasStations(camX, viewW, lampsOn) {
    const firstSlot = Math.max(0, Math.floor((camX - 360 - FIRST_SPBU_X) / SPBU_INTERVAL));
    const lastSlot = Math.ceil((camX + viewW + 360 - FIRST_SPBU_X) / SPBU_INTERVAL);

    for (let slot = firstSlot; slot <= lastSlot; slot++) {
      const spbu = getGasStationAtSlot(slot);
      if (!spbu) continue;

      // Marka area pengisian BBM di tepi lajur kiri
      const bayRoad = getRoadAtX(spbu.x, -53);
      ctx.save();
      ctx.translate(spbu.x, bayRoad.y);
      ctx.rotate(bayRoad.angle);

      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 2.2;
      ctx.setLineDash([12, 8]);
      ctx.strokeRect(-86, -8, 172, 20);
      ctx.setLineDash([]);

      ctx.fillStyle = "rgba(56, 189, 248, 0.36)";
      ctx.font = "600 8.5px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("AREA PENGISIAN BBM • SPBU", 0, 2);
      ctx.restore();

      // Bangunan & Kanopi SPBU di bahu jalan
      const stRoad = getRoadAtX(spbu.x, -72);
      ctx.save();
      ctx.translate(spbu.x, stRoad.y);
      ctx.rotate(stRoad.angle * 0.35);

      // Lantai beton pulau pompa
      ctx.fillStyle = "#cbd5e1";
      ctx.fillRect(-92, -6, 184, 6);

      // Pilar penyangga kanopi
      ctx.fillStyle = "#e2e8f0";
      ctx.fillRect(-62, -62, 6, 56);
      ctx.fillRect(56, -62, 6, 56);

      // Dispenser pompa BBM (kiri & kanan)
      [-28, 28].forEach((px) => {
        ctx.fillStyle = "#dc2626";
        ctx.beginPath();
        ctx.roundRect(px - 9, -28, 18, 22, 3);
        ctx.fill();

        ctx.fillStyle = "#0f172a";
        ctx.fillRect(px - 6, -24, 12, 7);
        ctx.fillStyle = "#34d399";
        ctx.fillRect(px - 4.5, -22.5, 9, 4);

        // Selang pompa
        ctx.strokeStyle = "#1e293b";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(px + 9, -18);
        ctx.quadraticCurveTo(px + 14, -12, px + 9, -8);
        ctx.stroke();
      });

      // Kanopi atap SPBU merah-putih-biru modern
      ctx.fillStyle = "#dc2626";
      ctx.beginPath();
      ctx.roundRect(-86, -74, 172, 13, [6, 6, 2, 2]);
      ctx.fill();

      ctx.fillStyle = "#f8fafc";
      ctx.fillRect(-82, -64, 164, 3);
      ctx.fillStyle = "#0284c7";
      ctx.fillRect(-82, -61, 164, 2.5);

      // Papan nama SPBU
      ctx.fillStyle = "#0f172a";
      ctx.beginPath();
      ctx.roundRect(-48, -82, 96, 11, 3);
      ctx.fill();
      ctx.fillStyle = "#facc15";
      ctx.font = "700 6.5px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("SPBU • SOLAR", 0, -76.5);

      // Totem rambu SPBU di sisi kanan
      ctx.fillStyle = "#334155";
      ctx.fillRect(98, -68, 4, 62);
      ctx.fillStyle = "#dc2626";
      ctx.beginPath();
      ctx.roundRect(88, -72, 24, 32, 4);
      ctx.fill();
      ctx.fillStyle = "#0f172a";
      ctx.fillRect(91, -66, 18, 20);
      ctx.fillStyle = "#38bdf8";
      ctx.font = "700 5.5px system-ui, sans-serif";
      ctx.fillText("BBM", 100, -59);
      ctx.fillStyle = "#34d399";
      ctx.fillText("1.5K", 100, -51);

      ctx.restore();
    }
  }

  function updateGasStationRefueling(dt) {
    isRefueling = false;
    const spbu = getNearestUpcomingSpbu(bus.x);
    if (!spbu) return;

    const dist = Math.abs(bus.x - spbu.x);
    if (dist < 135 && Math.abs(speed) < 2.2) {
      if (!ss) {
        if (spbuHintCooldown <= 0) {
          spbuHintCooldown = 4.2;
          showToast(
            `⛽ ${spbu.name}: Matikan mesin (tombol Power / [E]) untuk mulai isi BBM!`,
            3.2,
            "rgba(15, 23, 42, 0.88)"
          );
        }
        return;
      }

      if (fuel >= MAX_FUEL - 0.15) {
        fuel = MAX_FUEL;
        if (spbuHintCooldown <= 0) {
          spbuHintCooldown = 4.5;
          showToast(`⛽ Tangki BBM sudah penuh (100%)!`, 2.6, "rgba(16, 185, 129, 0.92)");
        }
        return;
      }

      if (money < 150) {
        if (spbuHintCooldown <= 0) {
          spbuHintCooldown = 4.5;
          showToast(`💸 Saldo tidak cukup untuk mengisi BBM!`, 2.8, "rgba(220, 38, 38, 0.94)");
        }
        return;
      }

      isRefueling = true;
      const desiredDelta = Math.min(MAX_FUEL - fuel, 18.0 * dt);
      const maxAffordableDelta = money / FUEL_PRICE_PER_PERCENT;
      const actualDelta = Math.max(0, Math.min(desiredDelta, maxAffordableDelta));

      if (actualDelta > 0) {
        fuel = Math.min(MAX_FUEL, fuel + actualDelta);
        money = Math.max(0, money - actualDelta * FUEL_PRICE_PER_PERCENT);
      }

      if (fuel >= MAX_FUEL - 0.1 || money < 150) {
        if (fuel >= MAX_FUEL - 0.1) fuel = MAX_FUEL;
        isRefueling = false;
        spbuHintCooldown = 4.5;
        sfx.playBoardingBell();
        saveGameToSlot("auto", true);
        showToast(
          `⛽ Pengisian selesai! BBM ${Math.round(fuel)}% • Sisa saldo ${formatRupiah(money)}`,
          3.4,
          "rgba(16, 185, 129, 0.94)"
        );
      }
    }
  }

  function getTrafficLightAtSlot(slotIdx) {
    if (slotIdx < 0) return null;
    const x = FIRST_TRAFFIC_LIGHT_X + slotIdx * TRAFFIC_LIGHT_INTERVAL;
    if (isNearAnyBusStop(x, 450)) return null;

    const offset = hashSeed(slotIdx * 43 + 11) * 24.0;
    const t = (simTime + offset) % 24.0;
    let state = "GREEN";
    if (t >= 11.0 && t < 13.5) state = "YELLOW";
    else if (t >= 13.5) state = "RED";

    return {
      id: slotIdx,
      x,
      stopLineX: x - 58,
      zebraStartX: x - 44,
      zebraEndX: x + 44,
      state,
      cycleT: t,
      violated: violatedTrafficLights.has(slotIdx),
    };
  }

  function drawZebraCrossAndTrafficLights(camX, viewW, lampsOn) {
    const firstSlot = Math.floor((camX - 300 - FIRST_TRAFFIC_LIGHT_X) / TRAFFIC_LIGHT_INTERVAL);
    const lastSlot = Math.ceil((camX + viewW + 300 - FIRST_TRAFFIC_LIGHT_X) / TRAFFIC_LIGHT_INTERVAL);

    for (let slot = firstSlot; slot <= lastSlot; slot++) {
      const tl = getTrafficLightAtSlot(slot);
      if (!tl) continue;

      const roadCenter = getRoadAtX(tl.x, -11);
      ctx.save();
      ctx.translate(tl.x, roadCenter.y);
      ctx.rotate(roadCenter.angle);

      // 1. Garis Berhenti Putih Flat
      ctx.fillStyle = "#f8fafc";
      ctx.fillRect(-62, -48, 6, 34);
      ctx.fillRect(56, 2, 6, 36);

      // 2. Zebra Cross Flat
      const stripeW = 54;
      const stripeH = 7;
      for (let sy = -45; sy <= 33; sy += 13) {
        ctx.fillStyle = "rgba(248, 250, 252, 0.90)";
        ctx.fillRect(-stripeW / 2, sy, stripeW, stripeH);
      }

      // 3. Pejalan Kaki Menyeberang Flat Minimalis saat Lampu Merah
      if (tl.state === "RED") {
        const redProgress = Math.min(1, (tl.cycleT - 13.5) / 9.5);
        const pedY = -52 + Math.sin(redProgress * Math.PI) * 86;
        const pedX = -8 + Math.sin(simTime * 5) * 2;
        const legSwing = Math.sin(simTime * 11) * 2.5;
        drawFlatPerson(ctx, pedX, pedY, "#f97316", legSwing, 0);
      }

      ctx.restore();

      // 4. Tiang & Box Lampu Merah Flat Minimalis
      const poleRoad = getRoadAtX(tl.x - 52, -66);
      ctx.save();
      ctx.translate(tl.x - 52, poleRoad.y);
      ctx.rotate(poleRoad.angle * 0.3);

      ctx.strokeStyle = "#94a3b8";
      ctx.lineWidth = 3.5;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, -86);
      ctx.lineTo(28, -86);
      ctx.stroke();

      ctx.fillStyle = "#1e293b";
      ctx.beginPath();
      ctx.roundRect(14, -92, 16, 40, 4);
      ctx.fill();

      const lights = [
        { y: -83, active: tl.state === "RED", onCol: "#ef4444", offCol: "#450a0a", glow: "rgba(239, 68, 68, 0.55)" },
        { y: -72, active: tl.state === "YELLOW", onCol: "#facc15", offCol: "#422006", glow: "rgba(250, 204, 21, 0.50)" },
        { y: -61, active: tl.state === "GREEN", onCol: "#22c55e", offCol: "#052e16", glow: "rgba(34, 197, 94, 0.50)" },
      ];

      lights.forEach((l) => {
        ctx.fillStyle = l.active ? l.onCol : l.offCol;
        ctx.beginPath();
        ctx.arc(22, l.y, 4.2, 0, Math.PI * 2);
        ctx.fill();

        if (l.active) {
          ctx.save();
          ctx.globalCompositeOperation = "lighter";
          const r = lampsOn ? 18 : 12;
          drawCachedGlow(ctx, 22, l.y, r, r, `tl_glow_${l.onCol}`, [
            [0, l.glow],
            [1, "rgba(0, 0, 0, 0)"],
          ]);
          ctx.restore();
        }
      });

      ctx.restore();
    }
  }

  // =========================================================================
  // 6D. TIANG LAMPU JALAN (PJU) & MEKANISME CAHAYA NEON REALISTIS
  // =========================================================================
  const STREETLIGHT_SPACING = 340;
  const STREETLIGHT_OFFSET_X = 210;

  function getStreetlightWorldInfo(slot) {
    const poleX = slot * STREETLIGHT_SPACING + STREETLIGHT_OFFSET_X;
    if (isNearAnyBusStop(poleX, 185)) return null;
    if (isNearAnyGasStation(poleX, 210)) return null;
    const modTl = (((poleX - FIRST_TRAFFIC_LIGHT_X) % TRAFFIC_LIGHT_INTERVAL) + TRAFFIC_LIGHT_INTERVAL) % TRAFFIC_LIGHT_INTERVAL;
    if (modTl < 130 || modTl > TRAFFIC_LIGHT_INTERVAL - 130) return null;

    const { zoneA, zoneB, t } = getZoneBlend(poleX);
    const zone = hashSeed(slot * 7 + 9) < t ? zoneB : zoneA;
    // Di pegunungan agak jarang, di desa sedang, di perkotaan setiap slot terpasang
    if (zone === 0 && hashSeed(slot * 11 + 5) < 0.35) return null;
    if (zone === 1 && hashSeed(slot * 11 + 5) < 0.15) return null;

    const roadBase = getRoadAtX(poleX, -67);
    const tilt = roadBase.angle * 0.22;
    const poleH = zone === 2 ? 96 : 88;
    const armReach = 22;

    // Koordinat ujung kap lampu neon di world-space
    const localTipX = armReach;
    const localTipY = -poleH - 2;
    const cosT = Math.cos(tilt);
    const sinT = Math.sin(tilt);
    const lampX = poleX + localTipX * cosT - localTipY * sinT;
    const lampY = roadBase.y + localTipX * sinT + localTipY * cosT;

    // Variasi suhu warna neon realistis (Cool White LED / Cyan Neon / Warm Sodium Neon)
    const colorSeed = hashSeed(slot * 19 + 3);
    let palette;
    if (zone === 2 && colorSeed > 0.62) {
      // Cool Ice-Blue Neon LED Perkotaan
      palette = {
        tubeCore: "#ffffff",
        tubeEdge: "#7dd3fc",
        glowInner: "rgba(224, 242, 254, 0.96)",
        glowMid: "rgba(56, 189, 248, 0.48)",
        glowOuter: "rgba(14, 165, 233, 0)",
        beamTop: "rgba(186, 230, 253, 0.34)",
        beamMid: "rgba(56, 189, 248, 0.13)",
        roadReflect: "rgba(56, 189, 248, 0.28)",
      };
    } else if (zone === 1 && colorSeed < 0.45) {
      // Warm Amber / Golden Neon Pedesaan
      palette = {
        tubeCore: "#fffbeb",
        tubeEdge: "#fde047",
        glowInner: "rgba(254, 249, 195, 0.96)",
        glowMid: "rgba(250, 204, 21, 0.46)",
        glowOuter: "rgba(234, 179, 8, 0)",
        beamTop: "rgba(254, 240, 138, 0.34)",
        beamMid: "rgba(250, 204, 21, 0.13)",
        roadReflect: "rgba(250, 204, 21, 0.26)",
      };
    } else {
      // Crisp Daylight-White Neon Tube PJU Modern
      palette = {
        tubeCore: "#ffffff",
        tubeEdge: "#bae6fd",
        glowInner: "rgba(255, 255, 255, 0.96)",
        glowMid: "rgba(125, 211, 252, 0.46)",
        glowOuter: "rgba(56, 189, 248, 0)",
        beamTop: "rgba(240, 249, 255, 0.36)",
        beamMid: "rgba(186, 230, 253, 0.14)",
        roadReflect: "rgba(186, 230, 253, 0.28)",
      };
    }

    return {
      slot,
      poleX,
      baseY: roadBase.y,
      roadCenterY: roadBase.rawY,
      tilt,
      poleH,
      armReach,
      lampX,
      lampY,
      zone,
      palette,
    };
  }

  function drawStreetlightPoles(camX, viewW, lampsOn) {
    const firstSlot = Math.floor((camX - 240) / STREETLIGHT_SPACING);
    const lastSlot = Math.ceil((camX + viewW + 240) / STREETLIGHT_SPACING);

    for (let slot = firstSlot; slot <= lastSlot; slot++) {
      const info = getStreetlightWorldInfo(slot);
      if (!info) continue;

      ctx.save();
      ctx.translate(info.poleX, info.baseY);
      ctx.rotate(info.tilt);

      // Pondasi beton tiang PJU di tepi trotoar
      ctx.fillStyle = "#334155";
      ctx.beginPath();
      ctx.roundRect(-5, -8, 10, 8, [2, 2, 0, 0]);
      ctx.fill();

      // Batang tiang utama (tapered steel pole)
      ctx.fillStyle = "#64748b";
      ctx.beginPath();
      ctx.moveTo(-2.6, -8);
      ctx.lineTo(2.6, -8);
      ctx.lineTo(1.5, -info.poleH + 6);
      ctx.lineTo(-1.5, -info.poleH + 6);
      ctx.closePath();
      ctx.fill();

      // Highlight logam tipis di sisi kiri tiang
      ctx.fillStyle = "#94a3b8";
      ctx.fillRect(-1.4, -info.poleH + 8, 1.0, info.poleH - 16);

      // Lengan lengkung PJU menjorok ke arah badan jalan
      ctx.strokeStyle = "#64748b";
      ctx.lineWidth = 2.6;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(0, -info.poleH + 8);
      ctx.quadraticCurveTo(2, -info.poleH - 5, info.armReach, -info.poleH - 2);
      ctx.stroke();

      // Rumah / Kap Lampu Neon PJU
      ctx.fillStyle = "#1e293b";
      ctx.beginPath();
      ctx.roundRect(info.armReach - 8, -info.poleH - 5.5, 18, 5, 2.5);
      ctx.fill();

      // Tabung lampu neon di bagian bawah kap (redup saat siang, menyala terang saat gelap)
      if (lampsOn) {
        ctx.fillStyle = info.palette.tubeCore;
        ctx.beginPath();
        ctx.roundRect(info.armReach - 6, -info.poleH - 1.2, 14, 2.6, 1.3);
        ctx.fill();
      } else {
        ctx.fillStyle = "#cbd5e1";
        ctx.beginPath();
        ctx.roundRect(info.armReach - 6, -info.poleH - 1.2, 14, 2.2, 1.1);
        ctx.fill();
      }

      ctx.restore();
    }
  }

  function drawRoadsideSceneryProps(camX, viewW, lampsOn) {
    const propSpacing = 320;
    const firstSlot = Math.floor((camX - 300) / propSpacing);
    const lastSlot = Math.ceil((camX + viewW + 300) / propSpacing);

    for (let slot = firstSlot; slot <= lastSlot; slot++) {
      const px = slot * propSpacing + 90;
      if (isNearAnyBusStop(px, 240)) continue;
      if (isNearAnyGasStation(px, 260)) continue;

      const { zoneA, zoneB, t } = getZoneBlend(px);
      const rMix = hashSeed(slot * 7 + 9);
      const zone = rMix < t ? zoneB : zoneA;

      const r1 = hashSeed(slot * 3 + 1);
      const r2 = hashSeed(slot * 3 + 2);
      const roadInfo = getRoadAtX(px, -74);

      ctx.save();
      ctx.translate(px, roadInfo.y);
      ctx.rotate(roadInfo.angle * 0.35);

      if (zone === 0) {
        // Pohon Pegunungan Flat Minimalis (2-Tone)
        const scale = 0.9 + r1 * 0.35;
        ctx.scale(scale, scale);
        ctx.fillStyle = "#78350f";
        ctx.fillRect(-3, -20, 6, 20);

        ctx.fillStyle = "#15803d";
        ctx.beginPath();
        ctx.moveTo(0, -82);
        ctx.lineTo(20, -20);
        ctx.lineTo(-20, -20);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = "#22c55e";
        ctx.beginPath();
        ctx.moveTo(0, -82);
        ctx.lineTo(0, -20);
        ctx.lineTo(-20, -20);
        ctx.closePath();
        ctx.fill();
      } else if (zone === 1) {
        if (r1 < 0.62) {
          // Rumah Desa / Warung Flat Minimalis
          const isWarung = r2 > 0.55;
          const hw = isWarung ? 84 : 94;
          const hh = 40;
          ctx.fillStyle = isWarung ? "#fef3c7" : "#f8fafc";
          ctx.fillRect(-hw / 2, -hh, hw, hh);

          ctx.fillStyle = isWarung ? "#0284c7" : "#c2410c";
          ctx.beginPath();
          ctx.moveTo(-hw / 2 - 6, -hh);
          ctx.lineTo(0, -hh - 20);
          ctx.lineTo(hw / 2 + 6, -hh);
          ctx.closePath();
          ctx.fill();

          ctx.fillStyle = "#78350f";
          ctx.fillRect(-7, -24, 14, 24);
          ctx.fillStyle = lampsOn ? "#fde047" : "#cbd5e1";
          ctx.fillRect(-hw / 2 + 12, -28, 12, 11);
          ctx.fillRect(hw / 2 - 24, -28, 12, 11);

          if (isWarung) {
            ctx.fillStyle = "#ef4444";
            ctx.fillRect(-hw / 2 - 4, -24, hw + 8, 5);
          }
        } else {
          // Pohon Rindang Desa Flat Kapsul 2-Tone
          ctx.fillStyle = "#78350f";
          ctx.fillRect(-3.5, -34, 7, 34);
          ctx.fillStyle = "#4d7c0f";
          ctx.beginPath();
          ctx.roundRect(-24, -64, 48, 34, 17);
          ctx.fill();
          ctx.fillStyle = "#65a30d";
          ctx.beginPath();
          ctx.roundRect(-24, -64, 24, 34, [17, 0, 0, 17]);
          ctx.fill();
        }
      } else {
        // Bangunan Kota Minimalis
        if (r1 < 0.72) {
          const rw = 102;
          const rh = r2 > 0.5 ? 74 : 56;
          ctx.fillStyle = r2 > 0.5 ? "#475569" : "#64748b";
          ctx.fillRect(-rw / 2, -rh, rw, rh);

          ctx.fillStyle = r2 > 0.5 ? "#38bdf8" : "#facc15";
          ctx.fillRect(-rw / 2, -rh, rw, 5);

          ctx.fillStyle = lampsOn ? "#fef08a" : "#bae6fd";
          ctx.fillRect(-rw / 2 + 12, -18, rw - 24, 18);
          if (rh > 65) {
            for (let wx = -rw / 2 + 14; wx <= rw / 2 - 26; wx += 26) {
              ctx.fillRect(wx, -rh + 14, 14, 12);
            }
          }
        }
      }

      ctx.restore();
    }

    // Gambar deretan Tiang PJU di sepanjang tepi jalan
    drawStreetlightPoles(camX, viewW, lampsOn);
  }

  function drawBusStopsAndPassengers(camX, viewW, lampsOn) {
    ensureBusStopsUpTo(camX + viewW + 30000);
    for (let i = 0; i < busStops.length; i++) {
      const stop = busStops[i];
      if (stop.x < camX - 320 || stop.x > camX + viewW + 320) continue;

      const bayRoad = getRoadAtX(stop.x, -53);
      ctx.save();
      ctx.translate(stop.x, bayRoad.y);
      ctx.rotate(bayRoad.angle);

      ctx.strokeStyle = "#facc15";
      ctx.lineWidth = 2.2;
      ctx.setLineDash([12, 8]);
      ctx.strokeRect(-72, -8, 144, 20);
      ctx.setLineDash([]);

      ctx.fillStyle = "rgba(250, 204, 21, 0.32)";
      ctx.font = "600 9px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("AREA HALTE BUS", 0, 2);
      ctx.restore();

      // Shelter halte diposisikan sejajar trotoar (-72) agar tidak menumpuk dengan jalur bus/bay (-53)
      const shelterRoad = getRoadAtX(stop.x, -72);
      ctx.save();
      ctx.translate(stop.x, shelterRoad.y);
      ctx.rotate(shelterRoad.angle);

      // Platform trotoar halte sejajar garis bahu jalan
      ctx.fillStyle = "#cbd5e1";
      ctx.fillRect(-66, -4, 132, 4);

      // Tiang penyangga belakang/samping lebih tipis & kontras
      ctx.fillStyle = "#94a3b8";
      ctx.fillRect(-48, -42, 4, 38);
      ctx.fillRect(44, -42, 4, 38);

      // Dinding kaca belakang semi-transparan
      ctx.fillStyle = "rgba(30, 41, 59, 0.52)";
      ctx.fillRect(-45, -40, 90, 36);

      // Bangku tunggu penumpang di dalam halte
      ctx.fillStyle = "#f59e0b";
      ctx.fillRect(-38, -14, 76, 3.5);
      ctx.fillStyle = "#475569";
      ctx.fillRect(-34, -10.5, 3.5, 6.5);
      ctx.fillRect(30.5, -10.5, 3.5, 6.5);

      // Atap kanopi halte dengan papan nama di depan atap agar tidak terpotong
      ctx.fillStyle = "#0284c7";
      ctx.beginPath();
      ctx.roundRect(-62, -49, 124, 8, [5, 5, 2, 2]);
      ctx.fill();
      ctx.fillStyle = "#facc15";
      ctx.fillRect(-58, -42, 116, 2);

      ctx.fillStyle = "#0f172a";
      ctx.beginPath();
      ctx.roundRect(-42, -56, 84, 9, 2.5);
      ctx.fill();
      ctx.fillStyle = "#f8fafc";
      ctx.font = "700 5.5px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(stop.name.toUpperCase(), 0, -51.5);

      // Rambu penanda HALTE di sisi kanan platform
      ctx.fillStyle = "#94a3b8";
      ctx.fillRect(70, -52, 3, 48);
      ctx.fillStyle = "#2563eb";
      ctx.beginPath();
      ctx.roundRect(60, -56, 23, 14, 3);
      ctx.fill();
      ctx.fillStyle = "#ffffff";
      ctx.font = "700 6.5px system-ui, sans-serif";
      ctx.fillText("HALTE", 71.5, -49);

      // Penumpang menunggu di trotoar depan halte (menghadap ke arah jalan/bus)
      if (!stop.served) {
        const shirtColors = ["#38bdf8", "#fb7185", "#a78bfa", "#34d399", "#fbbf24"];
        const drawCount = Math.min(5, stop.waitCount);
        for (let p = 0; p < drawCount; p++) {
          const px = -30 + p * 15;
          const waveArm = Math.abs(bus.x - stop.x) < 340 ? Math.sin(simTime * 10 + p) * 3 : 0;
          drawFlatPerson(ctx, px, 2, shirtColors[p % shirtColors.length], 0, waveArm);
        }
      }

      ctx.restore();
    }
  }

  function updateBusStopBoarding() {
    if (ss) return;
    ensureBusStopsUpTo(bus.x + 30000);
    for (let i = 0; i < busStops.length; i++) {
      const stop = busStops[i];
      if (stop.served) continue;

      const distToStop = Math.abs(bus.x - stop.x);
      if (distToStop < 120 && Math.abs(speed) < 2.2) {
        if (!doorOpen || doorProgress < 0.72) {
          if (!doorOpen && doorHintCooldown <= 0) {
            doorHintCooldown = 4.2;
            showToast(
              `🚏 ${stop.name}: Buka pintu dulu (tombol PINTU / [O]) untuk naik-turunkan penumpang!`,
              3.2,
              "rgba(15, 23, 42, 0.88)"
            );
          }
          break;
        }
        stop.served = true;

        let dropped = 0;
        let earned = 0;
        if (passengers > 0) {
          dropped = Math.max(1, Math.min(passengers, Math.ceil(passengers * 0.6)));
          passengers -= dropped;
          earned = dropped * FARE_PER_PASSENGER;
          money += earned;
        }

        const spaceLeft = Math.max(0, MAX_PASSENGERS - passengers);
        const boarded = Math.min(spaceLeft, stop.waitCount);
        passengers += boarded;

        sfx.playBoardingBell();
        saveGameToSlot("auto", true);

        if (dropped > 0 && boarded > 0) {
          showToast(
            `${stop.name}: ${dropped} turun (+${formatRupiah(earned)}), ${boarded} naik!`,
            3.6,
            "rgba(16, 185, 129, 0.94)"
          );
        } else if (boarded > 0) {
          showToast(
            `${stop.name}: +${boarded} Penumpang Naik! (Total: ${passengers})`,
            3.2,
            "rgba(5, 150, 105, 0.94)"
          );
        } else if (dropped > 0) {
          showToast(
            `${stop.name}: ${dropped} Penumpang Turun (+${formatRupiah(earned)})`,
            3.2,
            "rgba(16, 185, 129, 0.94)"
          );
        }
        break;
      }
    }
  }

  // Sistem pelanggaran lampu merah
  function checkTrafficViolations() {
    const nearestTlSlot = Math.round((bus.x - FIRST_TRAFFIC_LIGHT_X) / TRAFFIC_LIGHT_INTERVAL);
    const tl = getTrafficLightAtSlot(nearestTlSlot);
    if (tl && !tl.violated && tl.state === "RED" && speed > 4.0) {
      const busFrontX = bus.x + bus.halfLen * 0.85;
      if (busFrontX > tl.stopLineX + 12 && bus.x - bus.halfLen < tl.zebraEndX) {
        tl.violated = true;
        violatedTrafficLights.add(tl.id);
        const fine = 50000;
        money -= fine;
        ticketsCount += 1;
        sfx.playPenaltySiren();
        showToast(
          `TILANG LAMPU MERAH! Denda -${formatRupiah(fine)} (Tilang #${ticketsCount})`,
          3.8,
          "rgba(220, 38, 38, 0.95)"
        );
      }
    }
  }

  function drawUnlimitedRoad(camX, viewW, viewH, lampsOn) {
    const step = 104;
    const startX = Math.floor((camX - 240) / step) * step;
    const endX = Math.ceil((camX + viewW + 240) / step) * step;
    const deepBottomOffset = viewH + 900;

    const xs = [];
    const ys = [];
    for (let x = startX; x <= endX; x += step) {
      xs.push(x);
      ys.push(getTerrainY(x));
    }
    const segCount = xs.length - 1;

    // Batch segmen bahu jalan berdasarkan warna biome yang sama untuk memangkas puluhan draw call per frame
    const drawBatchedShoulderStrip = (colorKey, topOff, botOff) => {
      let runStart = 0;
      while (runStart < segCount) {
        const runColor = getBiomeColors(xs[runStart] + step * 0.5)[colorKey];
        let runEnd = runStart + 1;
        while (runEnd < segCount && getBiomeColors(xs[runEnd] + step * 0.5)[colorKey] === runColor) {
          runEnd++;
        }
        ctx.fillStyle = runColor;
        ctx.beginPath();
        ctx.moveTo(xs[runStart], ys[runStart] + topOff);
        for (let k = runStart + 1; k <= runEnd; k++) {
          ctx.lineTo(xs[k] + 0.6, ys[k] + topOff);
        }
        for (let k = runEnd; k >= runStart; k--) {
          ctx.lineTo(xs[k] + (k === runEnd ? 0.6 : 0), ys[k] + botOff);
        }
        ctx.closePath();
        ctx.fill();
        runStart = runEnd;
      }
    };
    drawBatchedShoulderStrip("shoulderTop", -92, -63);
    drawBatchedShoulderStrip("shoulderBody", 50, deepBottomOffset);

    const fillBand = (color, topOff, botOff) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(xs[0], ys[0] + topOff);
      for (let i = 1; i <= segCount; i++) {
        ctx.lineTo(xs[i] + 0.6, ys[i] + topOff);
      }
      for (let i = segCount; i >= 0; i--) {
        ctx.lineTo(xs[i] + (i === segCount ? 0.6 : 0), ys[i] + botOff);
      }
      ctx.closePath();
      ctx.fill();
    };

    fillBand("#f8fafc", -65, -60);
    fillBand(weatherRainIntensity > 0.4 ? "#334155" : "#475569", -61, 39);
    fillBand("#334155", 38, 47);
    fillBand("#e2e8f0", 47, 51);

    ctx.strokeStyle = "#cbd5e1";
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    for (let x = startX; x <= endX; x += step) {
      const y = getTerrainY(x) - 80;
      if (x === startX) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    const postStep = 160;
    const firstPost = Math.floor((camX - 200) / postStep) * postStep;
    const lastPost = Math.ceil((camX + viewW + 200) / postStep) * postStep;
    ctx.fillStyle = "#64748b";
    for (let px = firstPost; px <= lastPost; px += postStep) {
      const py = getTerrainY(px) - 82;
      ctx.fillRect(px - 2.5, py, 5, 17);
    }

    const dashPeriod = 140;
    const dashLen = 68;
    const firstDash = Math.floor((camX - 200) / dashPeriod) * dashPeriod;
    const lastDash = Math.ceil((camX + viewW + 200) / dashPeriod) * dashPeriod;
    ctx.fillStyle = "#facc15";
    for (let dx = firstDash; dx <= lastDash; dx += dashPeriod) {
      const midInfo = getRoadAtX(dx + dashLen * 0.5, -12);
      ctx.save();
      ctx.translate(dx + dashLen * 0.5, midInfo.y);
      ctx.rotate(midInfo.angle);
      ctx.fillRect(-dashLen * 0.5, -2.5, dashLen, 5);
      ctx.restore();
    }

    const firstKm = Math.floor((camX - 200) / PX_PER_KM) * PX_PER_KM;
    const lastKm = Math.ceil((camX + viewW + 200) / PX_PER_KM) * PX_PER_KM;
    for (let kx = firstKm; kx <= lastKm; kx += PX_PER_KM) {
      const kmNum = Math.round((kx - START_X) / PX_PER_KM);
      const ky = getTerrainY(kx) - 67;

      ctx.fillStyle = "#f8fafc";
      ctx.beginPath();
      ctx.roundRect(kx - 11, ky - 24, 22, 24, [6, 6, 0, 0]);
      ctx.fill();
      ctx.strokeStyle = "#334155";
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = "#0284c7";
      ctx.fillRect(kx - 10, ky - 23, 20, 7);

      ctx.fillStyle = "#0f172a";
      ctx.font = "600 8px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(`${kmNum}`, kx, ky - 9);
    }

    drawZebraCrossAndTrafficLights(camX, viewW, lampsOn);
    drawRoadsideSceneryProps(camX, viewW, lampsOn);
    drawPekuncenGarage(camX, viewW, lampsOn);
    drawSidewalkPedestrians(camX, viewW);
    drawGasStations(camX, viewW, lampsOn);
    drawBusStopsAndPassengers(camX, viewW, lampsOn);
  }

  // =========================================================================
  // 7. SMART NPC TRAFFIC & OVERTAKING SYSTEM (RESPECTING RED LIGHTS)
  // =========================================================================
  const npcCars = [];
  let nextNpcId = 1;

  function getMaxCarsPerDirection() {
    if (settings.trafficDensity === "SEPI") return 3;
    if (settings.trafficDensity === "RAMAI") return 8;
    return 5;
  }

  function pickRandomSpeedTier(modelType) {
    const r = Math.random();
    if (modelType === "truck" || modelType === "bus") {
      return r < 0.55
        ? { tier: "slow", baseSpeed: 28 + Math.random() * 10 }
        : { tier: "medium", baseSpeed: 40 + Math.random() * 12 };
    }
    if (r < 0.30) {
      return { tier: "slow", baseSpeed: 28 + Math.random() * 10 };
    } else if (r < 0.72) {
      return { tier: "medium", baseSpeed: 40 + Math.random() * 10 };
    } else {
      return { tier: "fast", baseSpeed: 54 + Math.random() * 14 };
    }
  }

  function isSlotClear(dir, subLane, spawnX, halfLen) {
    const minDist = halfLen + 145;
    if (dir === 1 && subLane === 0) {
      if (Math.abs(spawnX - bus.x) < bus.halfLen + minDist) return false;
    }
    for (const c of npcCars) {
      if (c.dir === dir && c.subLane === subLane) {
        if (Math.abs(spawnX - c.x) < c.model.halfLen + minDist) return false;
      }
    }
    return true;
  }

  function spawnNpcCar(dir, preferredX = null) {
    const model = NPC_MODELS[Math.floor(Math.random() * NPC_MODELS.length)];
    const palette = model.colors[Math.floor(Math.random() * model.colors.length)];
    const { tier, baseSpeed } = pickRandomSpeedTier(model.type);

    // Bus berada di lajur kiri/atas (subLane 0). Kendaraan searah (dir === 1) pakai subLane 1 agar tidak di sebelah kiri bus.
    let subLane = dir === 1 ? 1 : 0;
    if (dir === -1 && tier === "fast" && Math.random() < 0.35) {
      subLane = 1;
    }

    const safeW = viewW || 800;
    let spawnX = preferredX;
    if (spawnX === null) {
      if (dir === 1) {
        const spawnBehind = tier !== "slow" && Math.random() < 0.48;
        spawnX = spawnBehind
          ? bus.x - safeW * 0.65 - 180 - Math.random() * 260
          : bus.x + safeW * 0.85 + 180 + Math.random() * 320;
      } else {
        spawnX = bus.x + safeW * 0.85 + 180 + Math.random() * 360;
      }
    }

    if (!isSlotClear(dir, subLane, spawnX, model.halfLen)) {
      if (dir === -1) {
        subLane = 1 - subLane;
        if (!isSlotClear(dir, subLane, spawnX, model.halfLen)) return false;
      } else {
        return false;
      }
    }

    const offsets = dir === 1 ? LEFT_LANE_OFFSETS : RIGHT_LANE_OFFSETS;
    const roadInfo = getRoadAtX(spawnX, offsets[subLane]);

    npcCars.push({
      id: nextNpcId++,
      dir,
      subLane,
      currentOffsetY: offsets[subLane],
      x: spawnX,
      y: roadInfo.y,
      angle: roadInfo.angle,
      laneTilt: 0,
      pitch: 0,
      wheelAngle: Math.random() * Math.PI * 2,
      model,
      palette,
      tier,
      baseSpeed,
      currentSpeed: baseSpeed,
      braking: false,
      blinking: false,
      overtakeCooldown: 0,
    });
    return true;
  }

  function initTraffic(centerX = START_X) {
    npcCars.length = 0;
    spawnNpcCar(1, centerX + 310);
    spawnNpcCar(1, centerX + 720);
    spawnNpcCar(1, centerX - 300);
    spawnNpcCar(-1, centerX + 260);
    spawnNpcCar(-1, centerX + 680);
    spawnNpcCar(-1, centerX + 1100);
  }
  initTraffic(START_X);

  function canChangeSubLane(car, targetSubLane) {
    // Jangan biarkan kendaraan searah masuk ke subLane 0 (sebelah kiri bus)
    if (car.dir === 1 && targetSubLane === 0) {
      return false;
    }
    const safeFront = car.model.halfLen + 135;
    const safeBack = car.model.halfLen + 140;

    for (const other of npcCars) {
      if (other.id === car.id || other.dir !== car.dir) continue;
      if (other.subLane !== targetSubLane) continue;
      const forwardDist = (other.x - car.x) * car.dir;
      if (forwardDist > -other.model.halfLen - safeBack && forwardDist < other.model.halfLen + safeFront) {
        return false;
      }
    }
    return true;
  }

  function updateNpcTraffic(dt = 1 / 60, stepScale = 1.0) {
    const safeW = (viewW || 800) / CAMERA_ZOOM;
    const activeRadius = Math.max(1900, safeW * 1.85);
    const maxPerDir = getMaxCarsPerDirection();

    let leftCount = 0;
    let rightCount = 0;
    for (let k = 0; k < npcCars.length; k++) {
      if (npcCars[k].dir === 1) leftCount++;
      else rightCount++;
    }
    const spawnProb = 1 - Math.pow(1 - 0.06, stepScale);
    if (leftCount < maxPerDir && Math.random() < spawnProb) spawnNpcCar(1);
    if (rightCount < maxPerDir && Math.random() < spawnProb) spawnNpcCar(-1);

    for (let i = npcCars.length - 1; i >= 0; i--) {
      const car = npcCars[i];
      if (car.overtakeCooldown > 0) car.overtakeCooldown = Math.max(0, car.overtakeCooldown - dt);

      let minForwardGap = Infinity;
      let leaderSpeed = car.baseSpeed;

      const tlSlot = Math.round((car.x - FIRST_TRAFFIC_LIGHT_X) / TRAFFIC_LIGHT_INTERVAL);
      const tl = getTrafficLightAtSlot(tlSlot);
      if (tl && (tl.state === "RED" || tl.state === "YELLOW")) {
        const stopX = car.dir === 1 ? tl.stopLineX - 8 : tl.x + 66;
        const distToStopLine = (stopX - car.x) * car.dir - car.model.halfLen;
        if (distToStopLine > -6 && distToStopLine < 260) {
          minForwardGap = Math.min(minForwardGap, Math.max(0, distToStopLine));
          leaderSpeed = 0;
        }
      }

      if (car.dir === 1 && car.subLane === 1) {
        const offsetsSameDir = LEFT_LANE_OFFSETS;
        if (Math.abs(car.currentOffsetY - offsetsSameDir[0]) < 14) {
          const gapToBus = (bus.x - bus.halfLen) - (car.x + car.model.halfLen);
          if (gapToBus > -20 && gapToBus < minForwardGap) {
            minForwardGap = gapToBus;
            leaderSpeed = Math.max(0, speed);
          }
        }
      }

      for (const other of npcCars) {
        if (other.id === car.id || other.dir !== car.dir || other.subLane !== car.subLane) continue;
        const gap = (other.x - car.x) * car.dir - (car.model.halfLen + other.model.halfLen);
        if (gap > -15 && gap < minForwardGap) {
          minForwardGap = gap;
          leaderSpeed = other.currentSpeed;
        }
      }

      const desiredSafeGap = 100 + car.currentSpeed * 1.65;

      if (minForwardGap < desiredSafeGap && leaderSpeed > 3 && car.baseSpeed > leaderSpeed + 4 && car.overtakeCooldown <= 0) {
        const altSubLane = 1 - car.subLane;
        if (canChangeSubLane(car, altSubLane)) {
          car.subLane = altSubLane;
          car.overtakeCooldown = 1.6;
        }
      }

      if (car.dir === 1 && car.subLane !== 1) {
        car.subLane = 1;
      }

      let targetSpeed = car.baseSpeed;
      if (minForwardGap < desiredSafeGap) {
        if (leaderSpeed === 0 && minForwardGap < 28) {
          targetSpeed = 0;
        } else {
          const ratio = Math.max(0, (minForwardGap - 22) / (desiredSafeGap - 22));
          targetSpeed = Math.min(car.baseSpeed, leaderSpeed + (car.baseSpeed - leaderSpeed) * ratio * 0.45);
          if (leaderSpeed === 0) targetSpeed = Math.min(car.baseSpeed, ratio * 38);
        }
      }

      const prevSpeed = car.currentSpeed;
      const baseAccelRate = targetSpeed < car.currentSpeed ? 0.18 : 0.065;
      const accelRate = 1 - Math.pow(1 - baseAccelRate, stepScale);
      car.currentSpeed += (targetSpeed - car.currentSpeed) * accelRate;
      if (car.currentSpeed < 0.25 && targetSpeed === 0) car.currentSpeed = 0;

      car.braking =
        prevSpeed - car.currentSpeed > 0.12 * stepScale ||
        (car.currentSpeed < 2 && leaderSpeed === 0) ||
        (car.currentSpeed < car.baseSpeed * 0.65 && minForwardGap < desiredSafeGap);

      const offsets = car.dir === 1 ? LEFT_LANE_OFFSETS : RIGHT_LANE_OFFSETS;
      const targetOffsetY = offsets[car.subLane];
      const dy = targetOffsetY - car.currentOffsetY;
      const laneLerp = 1 - Math.pow(1 - 0.085, stepScale);
      car.currentOffsetY += dy * laneLerp;
      car.blinking = Math.abs(dy) > 1.2;
      car.laneTilt = Math.max(-0.09, Math.min(0.09, dy * 0.0045));

      const vx = car.dir * car.currentSpeed * WORLD_PX_PER_KMH * stepScale;
      car.x += vx;
      car.wheelAngle += (car.currentSpeed * WORLD_PX_PER_KMH * stepScale) / car.model.wheelR;

      const targetPitch = car.braking ? 0.024 : targetSpeed - car.currentSpeed > 2.0 ? -0.015 : 0;
      const pitchLerp = 1 - Math.pow(1 - 0.14, stepScale);
      car.pitch += (targetPitch - car.pitch) * pitchLerp;

      const roadInfo = getRoadAtX(car.x, car.currentOffsetY);
      car.y = roadInfo.y;
      car.angle = roadInfo.angle;

      if (Math.abs(car.x - bus.x) > activeRadius) {
        npcCars.splice(i, 1);
      }
    }
  }

  const particles = [];
  function spawnSmoke(x, y, radiusMin, radiusMax, vxMin, vxMax, vyMin, vyMax, alpha) {
    particles.push({
      x,
      y,
      vx: vxMin + Math.random() * (vxMax - vxMin),
      vy: vyMin + Math.random() * (vyMax - vyMin),
      r: radiusMin + Math.random() * (radiusMax - radiusMin),
      life: 0,
      maxLife: 1.0,
      alpha,
    });
  }

  // =========================================================================
  // 8. SAVE / LOAD & NEW GAME SESSION MANAGEMENT
  // =========================================================================
  function getAllSaves() {
    try {
      const raw = localStorage.getItem(STORAGE_SAVES_KEY) || localStorage.getItem(LEGACY_SAVES_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch (_) {
      return {};
    }
  }

  function saveGameToSlot(slotKey, silent = false) {
    try {
      const all = getAllSaves();
      const now = new Date();
      const dateStr = now.toLocaleDateString("id-ID", {
        day: "2-digit",
        month: "short",
        year: "numeric",
      });
      const timeStr = now.toLocaleTimeString("id-ID", {
        hour: "2-digit",
        minute: "2-digit",
      });

      all[slotKey] = {
        savedAt: `${dateStr} ${timeStr}`,
        busX: bus.x,
        money,
        fuel,
        passengers,
        ticketsCount,
        simTime,
        servedStopIds: busStops.filter((s) => s.served).map((s) => s.id),
        violatedLightIds: Array.from(violatedTrafficLights),
        zoneLabel: getZoneLabel(bus.x),
        distanceKm: Math.max(0, (bus.x - START_X) / PX_PER_KM).toFixed(1),
      };
      localStorage.setItem(STORAGE_SAVES_KEY, JSON.stringify(all));
      if (!silent) {
        showToast(`Game tersimpan di ${slotKey === "auto" ? "Auto Save" : "Slot " + slotKey}!`, 2.6);
      }
    } catch (_) {
      if (!silent) {
        showToast("Gagal menyimpan data game.", 2.6, "rgba(220, 38, 38, 0.94)");
      }
    }
  }

  function startNewGame() {
    speed = 0.0;
    n = 0.0;
    jarum = 0.0;
    ss = true;
    horn = false;
    doorOpen = false;
    doorProgress = 0.0;
    doorHintCooldown = 0.0;
    gasPressed = false;
    remPressed = false;
    koplingPressed = false;
    clutchEngage = 1.0;
    engineRpm = 0.0;
    clutchHintCooldown = 0.0;
    prevRemPressed = false;
    highSpeedBrakeAccum = 0.0;
    prevGasPressed = false;
    lastTurboBoost = 0.0;
    currentGear = "N";
    shifterGateX = GEAR_SPECS["N"].gateCol;
    shifterGateY = GEAR_SPECS["N"].gateRow;
    shifterVelX = 0.0;
    shifterVelY = 0.0;
    N = true;
    R_D = false;

    money = 150000;
    fuel = 88.0;
    isRefueling = false;
    fuelWarningCooldown = 0.0;
    spbuHintCooldown = 0.0;
    passengers = 0;
    ticketsCount = 0;
    simTime = 0;

    bus.x = START_X;
    const roadInfo = getRoadAtX(bus.x, LEFT_LANE_OFFSETS[0]);
    bus.y = roadInfo.y;
    bus.angle = roadInfo.angle;
    bus.pitch = 0;

    violatedTrafficLights.clear();
    particles.length = 0;
    rainSplashes.length = 0;
    tireSplashes.length = 0;
    resetBusStops();
    initTraffic(START_X);

    activeModal = null;
    gameState = "PLAYING";
    if (settings.bgmEnabled) sfx.setBgmEnabled(true);
    showToast("Selamat bertugas! Nyalakan mesin (tombol Power) untuk mulai.", 3.4, "rgba(15, 23, 42, 0.88)");
  }

  function loadGameFromSlot(slotKey) {
    const all = getAllSaves();
    const data = all[slotKey];
    if (!data) {
      showToast("Slot penyimpanan masih kosong!", 2.4, "rgba(220, 38, 38, 0.94)");
      return false;
    }

    speed = 0.0;
    n = 0.0;
    jarum = 0.0;
    ss = true;
    horn = false;
    doorOpen = false;
    doorProgress = 0.0;
    doorHintCooldown = 0.0;
    gasPressed = false;
    remPressed = false;
    koplingPressed = false;
    clutchEngage = 1.0;
    engineRpm = 0.0;
    clutchHintCooldown = 0.0;
    prevRemPressed = false;
    highSpeedBrakeAccum = 0.0;
    prevGasPressed = false;
    lastTurboBoost = 0.0;
    currentGear = "N";
    shifterGateX = GEAR_SPECS["N"].gateCol;
    shifterGateY = GEAR_SPECS["N"].gateRow;
    shifterVelX = 0.0;
    shifterVelY = 0.0;
    N = true;
    R_D = false;

    bus.x = typeof data.busX === "number" ? data.busX : START_X;
    money = typeof data.money === "number" ? data.money : 150000;
    fuel = typeof data.fuel === "number" ? Math.max(0, Math.min(MAX_FUEL, data.fuel)) : 88.0;
    isRefueling = false;
    fuelWarningCooldown = 0.0;
    spbuHintCooldown = 0.0;
    passengers = typeof data.passengers === "number" ? data.passengers : 0;
    ticketsCount = typeof data.ticketsCount === "number" ? data.ticketsCount : 0;
    simTime = typeof data.simTime === "number" ? data.simTime : 0;

    const roadInfo = getRoadAtX(bus.x, LEFT_LANE_OFFSETS[0]);
    bus.y = roadInfo.y;
    bus.angle = roadInfo.angle;
    bus.pitch = 0;

    resetBusStops();
    ensureBusStopsUpTo(bus.x + 40000);
    const servedSet = new Set(Array.isArray(data.servedStopIds) ? data.servedStopIds : []);
    busStops.forEach((s) => {
      if (servedSet.has(s.id) || s.x < bus.x - 160) {
        s.served = true;
      }
    });

    violatedTrafficLights.clear();
    if (Array.isArray(data.violatedLightIds)) {
      data.violatedLightIds.forEach((id) => violatedTrafficLights.add(id));
    }

    particles.length = 0;
    rainSplashes.length = 0;
    tireSplashes.length = 0;
    initTraffic(bus.x);

    activeModal = null;
    gameState = "PLAYING";
    if (settings.bgmEnabled) sfx.setBgmEnabled(true);
    showToast(
      `Data dimuat! Saldo ${formatRupiah(money)} • ${passengers} Penumpang`,
      3.4,
      "rgba(16, 185, 129, 0.94)"
    );
    return true;
  }

  // =========================================================================
  // 9. CONTROLS & 6-SPEED MANUAL GEARBOX + CLUTCH LOGIC (R - N - 1..6)
  // =========================================================================
  function applyGearState(gearCode, silent = false) {
    const valid = GEAR_SPECS[gearCode] ? gearCode : "N";
    if (currentGear !== valid && !silent) {
      sfx.playGearShiftClick(0.36, valid);
      if (lastTurboBoost > 0.34 && valid !== "N" && valid !== "R") {
        sfx.playTurboBlowoff(lastTurboBoost);
        lastTurboBoost = 0;
      }
    }
    currentGear = valid;
    if (valid === "N") {
      N = true;
      R_D = false;
    } else if (valid === "R") {
      N = false;
      R_D = false;
    } else {
      N = false;
      R_D = true;
    }
  }

  function setGear(gearCode, force = false) {
    const valid = GEAR_SPECS[gearCode] ? gearCode : "N";
    if (valid === currentGear) return true;

    // Saat mesin menyala, masuk ke gigi 1-6 atau R wajib menginjak pedal KOPLING
    if (!force && !ss && valid !== "N" && !koplingPressed) {
      sfx.playGearGrind();
      if (clutchHintCooldown <= 0) {
        clutchHintCooldown = 2.4;
        showToast("🦶 Injak pedal KOPLING dulu untuk oper gigi!", 2.2, "rgba(217, 119, 6, 0.94)");
      }
      return false;
    }

    // Proteksi gigi mundur (R) saat bus masih melaju cepat ke depan
    if (!force && valid === "R" && speed > 6.0) {
      sfx.playGearGrind();
      showToast("⚠️ Hentikan bus dulu sebelum masuk gigi Mundur (R)!", 2.4, "rgba(220, 38, 38, 0.94)");
      return false;
    }

    applyGearState(valid, false);
    return true;
  }

  function shiftGearStep(delta) {
    const idx = GEAR_ORDER.indexOf(currentGear);
    const nextIdx = Math.max(0, Math.min(GEAR_ORDER.length - 1, idx + delta));
    setGear(GEAR_ORDER[nextIdx], false);
  }

  function toggleEngineSS() {
    sfx.ensureContext();
    clearTimeout(startTimer);
    if (ss) {
      if (fuel <= 0.1) {
        sfx.playEngineStart(0.45);
        showToast("⛽ Tangki BBM kosong! Isi bahan bakar di SPBU dulu.", 3.2, "rgba(220, 38, 38, 0.94)");
        return;
      }
      ss = false;
      engineRpm = 750;
      sfx.playEngineStart(0.85);
      sfx.startEngineStartingLoop(0.65);
      startTimer = setTimeout(() => {
        sfx.stopEngineStartingLoop();
        applyGearState("N", true);
      }, 250);
    } else {
      ss = true;
      engineRpm = 0;
      sfx.stopEngineStartingLoop();
      sfx.playEngineStop(0.80);
    }
  }

  function setHornDown() {
    if (ss || gameState !== "PLAYING" || activeModal) return;
    clearTimeout(hornTimer);
    if (!horn) {
      horn = true;
      sfx.playCarHorn(0.78);
    }
  }

  function setHornUp() {
    clearTimeout(hornTimer);
    hornTimer = setTimeout(() => {
      horn = false;
      sfx.stopCarHorn();
    }, 350);
  }

  function toggleDoor() {
    if (gameState !== "PLAYING" || activeModal !== null) return;
    sfx.ensureContext();
    doorOpen = !doorOpen;
    doorHintCooldown = 0;
    sfx.playDoorToggle(doorOpen);
  }

  let hitboxes = {};
  const activePointers = new Map();

  function pointInRect(px, py, r) {
    return r && px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h;
  }

  function handleMenuAction(btnId) {
    sfx.ensureContext();
    sfx.playUiClick();

    if (btnId === "menu_play") {
      startNewGame();
    } else if (btnId === "menu_load" || btnId === "pause_load") {
      activeModal = "LOAD";
    } else if (btnId === "menu_settings") {
      activeModal = "SETTINGS";
    } else if (btnId === "modal_close") {
      activeModal = null;
    } else if (btnId === "pause_open") {
      gasPressed = false;
      remPressed = false;
      koplingPressed = false;
      horn = false;
      sfx.stopCarHorn();
      gameState = "PAUSED";
      activeModal = null;
    } else if (btnId === "pause_resume") {
      activeModal = null;
      gameState = "PLAYING";
    } else if (btnId === "pause_save") {
      activeModal = "SAVE";
    } else if (btnId === "pause_main_menu") {
      saveGameToSlot("auto", true);
      gasPressed = false;
      remPressed = false;
      koplingPressed = false;
      horn = false;
      sfx.stopCarHorn();
      activeModal = null;
      gameState = "MENU";
    } else if (btnId === "set_bgm") {
      sfx.setBgmEnabled(!settings.bgmEnabled);
    } else if (btnId === "set_sfx") {
      settings.sfxEnabled = !settings.sfxEnabled;
      if (!settings.sfxEnabled) {
        sfx.stopCarHorn();
        sfx.stopEngineStartingLoop();
      }
      saveSettings();
    } else if (btnId === "set_traffic") {
      const order = ["SEPI", "NORMAL", "RAMAI"];
      const next = order[(order.indexOf(settings.trafficDensity) + 1) % order.length];
      settings.trafficDensity = next;
      saveSettings();
    } else if (btnId === "set_weather") {
      const order = ["AUTO", "CLEAR", "RAIN"];
      const next = order[(order.indexOf(settings.weatherMode) + 1) % order.length];
      settings.weatherMode = next;
      saveSettings();
    } else if (btnId === "set_time" || btnId === "hud_time_toggle") {
      const order = ["REALTIME", "MORNING", "AFTERNOON", "EVENING", "NIGHT"];
      const labels = {
        REALTIME: "Real-Time (Jam Perangkat)",
        MORNING: "Pagi (07:30)",
        AFTERNOON: "Siang (12:30)",
        EVENING: "Sore (17:45)",
        NIGHT: "Malam (22:00)",
      };
      const next = order[(order.indexOf(settings.timeMode) + 1) % order.length];
      settings.timeMode = next;
      dayPhase = getEffectiveDayPhase();
      saveSettings();
      if (btnId === "hud_time_toggle") {
        showToast(`Waktu diatur: ${labels[next]}`, 2.0, "rgba(15, 23, 42, 0.88)");
      }
    } else if (btnId === "set_orientation" || btnId === "hud_orient_toggle") {
      cycleOrientationMode(btnId === "hud_orient_toggle");
    } else if (btnId.startsWith("load_slot_")) {
      const slotKey = btnId.replace("load_slot_", "");
      loadGameFromSlot(slotKey);
    } else if (btnId.startsWith("save_slot_")) {
      const slotKey = btnId.replace("save_slot_", "");
      saveGameToSlot(slotKey, false);
      activeModal = null;
      gameState = "PLAYING";
    }
  }

  function updateHoldControlsFromPointers() {
    if (gameState !== "PLAYING" || activeModal !== null) {
      gasPressed = false;
      remPressed = false;
      koplingPressed = false;
      if (horn) setHornUp();
      return;
    }
    let gasHeld = false;
    let remHeld = false;
    let koplingHeld = false;
    let hornHeld = false;
    for (const [pid, pt] of activePointers.entries()) {
      if (pid === shifterPointerId) continue;
      if (pointInRect(pt.x, pt.y, hitboxes.gas)) gasHeld = true;
      if (pointInRect(pt.x, pt.y, hitboxes.rem)) remHeld = true;
      if (pointInRect(pt.x, pt.y, hitboxes.kopling)) koplingHeld = true;
      if (pointInRect(pt.x, pt.y, hitboxes.horn)) hornHeld = true;
    }
    if (koplingHeld !== koplingPressed) {
      sfx.playClutchPedal(koplingHeld);
    }
    gasPressed = gasHeld;
    remPressed = remHeld;
    koplingPressed = koplingHeld;
    if (hornHeld && !horn) setHornDown();
    else if (!hornHeld && horn) setHornUp();
  }

  canvas.addEventListener("pointerdown", (e) => {
    sfx.ensureContext();
    const pt = getPointerPos(e);

    // Cek tombol Menu / Modal terlebih dahulu jika berada di MENU, PAUSED, atau ada Modal aktif
    if (gameState !== "PLAYING" || activeModal !== null) {
      for (let i = menuButtons.length - 1; i >= 0; i--) {
        const b = menuButtons[i];
        if (pointInRect(pt.x, pt.y, b)) {
          handleMenuAction(b.id);
          return;
        }
      }
      return;
    }

    // Tombol Orientasi Layar di HUD atas saat PLAYING
    if (pointInRect(pt.x, pt.y, hitboxes.orientBtn)) {
      handleMenuAction("hud_orient_toggle");
      return;
    }

    // Tombol Pengaturan Day-Night Cycle di HUD atas saat PLAYING
    if (pointInRect(pt.x, pt.y, hitboxes.timeBtn)) {
      handleMenuAction("hud_time_toggle");
      return;
    }

    // Tombol Menu/Pause di ujung kanan HUD atas saat PLAYING
    if (pointInRect(pt.x, pt.y, hitboxes.menuBtn)) {
      handleMenuAction("pause_open");
      return;
    }

    activePointers.set(e.pointerId, { x: pt.x, y: pt.y });
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch (_) {}

    if (pointInRect(pt.x, pt.y, hitboxes.ss)) {
      toggleEngineSS();
    } else if (pointInRect(pt.x, pt.y, hitboxes.door)) {
      toggleDoor();
    } else if (pointInRect(pt.x, pt.y, hitboxes.shifter)) {
      shifterPointerId = e.pointerId;
      shifterDragging = true;
      selectGearFromShifterPoint(pt.x, pt.y, hitboxes.shifter);
    }
    updateHoldControlsFromPointers();
  });

  canvas.addEventListener("pointermove", (e) => {
    const pt = getPointerPos(e);
    // Update hover state untuk tombol menu
    if (gameState !== "PLAYING" || activeModal !== null) {
      let foundHover = null;
      for (let i = menuButtons.length - 1; i >= 0; i--) {
        if (pointInRect(pt.x, pt.y, menuButtons[i])) {
          foundHover = menuButtons[i].id;
          break;
        }
      }
      hoveredButtonId = foundHover;
      canvas.style.cursor = foundHover ? "pointer" : "default";
      return;
    } else {
      const overHudBtn =
        pointInRect(pt.x, pt.y, hitboxes.orientBtn) ||
        pointInRect(pt.x, pt.y, hitboxes.timeBtn) ||
        pointInRect(pt.x, pt.y, hitboxes.menuBtn) ||
        pointInRect(pt.x, pt.y, hitboxes.ss) ||
        pointInRect(pt.x, pt.y, hitboxes.door) ||
        pointInRect(pt.x, pt.y, hitboxes.horn) ||
        pointInRect(pt.x, pt.y, hitboxes.shifter);
      canvas.style.cursor = overHudBtn ? "pointer" : "default";
    }

    if (!activePointers.has(e.pointerId)) return;
    activePointers.set(e.pointerId, { x: pt.x, y: pt.y });

    if (e.pointerId === shifterPointerId && shifterDragging && hitboxes.shifter) {
      selectGearFromShifterPoint(pt.x, pt.y, hitboxes.shifter);
      return;
    }

    updateHoldControlsFromPointers();
  });

  function clearPointer(e) {
    try {
      if (canvas.hasPointerCapture && canvas.hasPointerCapture(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
      }
    } catch (_) {}

    if (e.pointerId === shifterPointerId) {
      shifterPointerId = null;
      shifterDragging = false;
    }
    activePointers.delete(e.pointerId);
    updateHoldControlsFromPointers();
  }

  window.addEventListener("pointerup", clearPointer);
  window.addEventListener("pointercancel", clearPointer);

  window.addEventListener("keydown", (e) => {
    if (e.repeat) return;
    if (e.code === "Escape") {
      if (activeModal !== null) {
        activeModal = null;
      } else if (gameState === "PLAYING") {
        handleMenuAction("pause_open");
      } else if (gameState === "PAUSED") {
        handleMenuAction("pause_resume");
      }
      return;
    }

    if (gameState !== "PLAYING" || activeModal !== null) return;

    if (e.code === "ArrowRight" || e.code === "KeyD") gasPressed = true;
    if (e.code === "ArrowLeft" || e.code === "KeyA") remPressed = true;
    if (e.code === "ShiftLeft" || e.code === "ShiftRight" || e.code === "KeyC") {
      if (!koplingPressed) sfx.playClutchPedal(true);
      koplingPressed = true;
    }
    if (e.code === "Space") setHornDown();
    if (e.code === "KeyE") toggleEngineSS();
    if (e.code === "KeyN") setGear("N", false);
    if (e.code === "KeyR") setGear("R", false);
    if (e.code === "Digit1" || e.code === "Numpad1") setGear("1", false);
    if (e.code === "Digit2" || e.code === "Numpad2") setGear("2", false);
    if (e.code === "Digit3" || e.code === "Numpad3") setGear("3", false);
    if (e.code === "Digit4" || e.code === "Numpad4") setGear("4", false);
    if (e.code === "Digit5" || e.code === "Numpad5") setGear("5", false);
    if (e.code === "Digit6" || e.code === "Numpad6") setGear("6", false);
    if (e.code === "ArrowUp" || e.code === "KeyG") shiftGearStep(1);
    if (e.code === "ArrowDown") shiftGearStep(-1);
    if (e.code === "KeyO" || e.code === "KeyP") toggleDoor();
  });
  window.addEventListener("keyup", (e) => {
    if (e.code === "ArrowRight" || e.code === "KeyD") gasPressed = false;
    if (e.code === "ArrowLeft" || e.code === "KeyA") remPressed = false;
    if (e.code === "ShiftLeft" || e.code === "ShiftRight" || e.code === "KeyC") {
      if (koplingPressed) sfx.playClutchPedal(false);
      koplingPressed = false;
    }
    if (e.code === "Space") setHornUp();
  });

  // =========================================================================
  // 10. SIMULATION STEP (DELTA-TIME NORMALIZED TO 60 FPS BASELINE)
  // =========================================================================
  function stepSimulation(dt, stepScale) {
    // Saat di Main Menu, tetap update real-time clock & cuaca agar background hidup
    if (gameState === "MENU") {
      simTime += dt;
      updateWeatherAndTime(dt, stepScale);
      const isPortraitMenu = getEffectivePortrait(viewW, viewH);
      const menuWorldW = viewW / CAMERA_ZOOM;
      const menuCamX = bus.x - menuWorldW * (isPortraitMenu ? 0.44 : 0.38);
      updateRainSplashes(dt, stepScale, menuCamX, menuWorldW);
      const roadInfo = getRoadAtX(bus.x, LEFT_LANE_OFFSETS[0]);
      bus.y = roadInfo.y;
      bus.angle = roadInfo.angle;
      sfx.updateRunningHum();
      return;
    }

    if (gameState === "PAUSED" || activeModal !== null) {
      updateWeatherAndTime(0, 0);
      sfx.updateRunningHum();
      return;
    }

    simTime += dt;
    if (toastTimer > 0) toastTimer = Math.max(0, toastTimer - dt);
    if (doorHintCooldown > 0) doorHintCooldown = Math.max(0, doorHintCooldown - dt);
    if (fuelWarningCooldown > 0) fuelWarningCooldown = Math.max(0, fuelWarningCooldown - dt);
    if (spbuHintCooldown > 0) spbuHintCooldown = Math.max(0, spbuHintCooldown - dt);
    if (clutchHintCooldown > 0) clutchHintCooldown = Math.max(0, clutchHintCooldown - dt);

    // Interpolasi kopling (0 = diinjak penuh / lepas tenaga, 1 = terhubung ke roda)
    const targetClutch = koplingPressed ? 0.0 : 1.0;
    const clutchLerp = 1 - Math.pow(1 - (koplingPressed ? 0.34 : 0.22), stepScale);
    clutchEngage += (targetClutch - clutchEngage) * clutchLerp;
    if (Math.abs(targetClutch - clutchEngage) < 0.005) clutchEngage = targetClutch;

    // Konsumsi BBM saat mesin menyala (mempertimbangkan RPM & bukaan gas)
    if (!ss && fuel > 0) {
      const rpmLoad = Math.max(0, (engineRpm - 750) / 2450);
      const throttleLoad = gasPressed ? 0.42 + rpmLoad * 0.35 : 0.07;
      const fuelBurnRate = 0.014 + (rpmLoad * 0.45 + throttleLoad) * 0.115;
      fuel = Math.max(0, fuel - fuelBurnRate * dt);

      if (fuel <= 20 && fuel > 0 && fuelWarningCooldown <= 0) {
        fuelWarningCooldown = 18.0;
        const nearSpbu = getNearestUpcomingSpbu(bus.x);
        const spbuDistStr = nearSpbu
          ? ` (${Math.max(0, (nearSpbu.x - bus.x) / PX_PER_KM).toFixed(1)} km lagi)`
          : "";
        showToast(
          `⛽ BBM menipis (${Math.round(fuel)}%)! Segera mampir ke SPBU terdekat${spbuDistStr}.`,
          3.6,
          "rgba(217, 119, 6, 0.94)"
        );
      } else if (fuel <= 0) {
        fuel = 0;
        ss = true;
        sfx.stopEngineStartingLoop();
        sfx.playEngineStop(0.80);
        showToast("⛽ BBM HABIS! Mesin mati — berhenti di SPBU untuk mengisi ulang.", 4.2, "rgba(220, 38, 38, 0.95)");
      }
    }

    const targetDoor = doorOpen ? 1.0 : 0.0;
    const doorLerp = 1 - Math.pow(1 - 0.14, stepScale);
    doorProgress += (targetDoor - doorProgress) * doorLerp;
    if (Math.abs(targetDoor - doorProgress) < 0.004) doorProgress = targetDoor;

    updateWeatherAndTime(dt, stepScale);
    const isPortraitPlay = getEffectivePortrait(viewW, viewH);
    const playWorldW = viewW / CAMERA_ZOOM;
    const playCamX = bus.x - playWorldW * (isPortraitPlay ? 0.44 : 0.38);
    updateRainSplashes(dt, stepScale, playCamX, playWorldW);

    // Animasi pegas tuas persneling H-Gate 6 percepatan
    {
      const targetSpec = GEAR_SPECS[currentGear] || GEAR_SPECS["N"];
      const stiffness = 0.30 * stepScale;
      const damping = Math.pow(0.60, stepScale);
      shifterVelX = (shifterVelX + (targetSpec.gateCol - shifterGateX) * stiffness) * damping;
      shifterVelY = (shifterVelY + (targetSpec.gateRow - shifterGateY) * stiffness) * damping;
      shifterGateX += shifterVelX * stepScale;
      shifterGateY += shifterVelY * stepScale;
      if (Math.abs(targetSpec.gateCol - shifterGateX) < 0.002 && Math.abs(shifterVelX) < 0.002) {
        shifterGateX = targetSpec.gateCol;
        shifterVelX = 0;
      }
      if (Math.abs(targetSpec.gateRow - shifterGateY) < 0.002 && Math.abs(shifterVelY) < 0.002) {
        shifterGateY = targetSpec.gateRow;
        shifterVelY = 0;
      }
    }

    let targetPitch = 0;
    const activeGearSpec = GEAR_SPECS[currentGear] || GEAR_SPECS["N"];
    const driveCoupled = !ss && currentGear !== "N" && clutchEngage > 0.25;

    // Simulasi putaran mesin (RPM) & rev counter
    if (ss) {
      engineRpm = Math.max(0, engineRpm - 65 * stepScale);
      n = 0;
    } else {
      const IDLE_RPM = 750;
      const MAX_RPM = 3200;
      if (gasPressed && (currentGear === "N" || clutchEngage < 0.45)) {
        n = Math.min(2.0, n + 0.068 * stepScale);
      } else if (!gasPressed) {
        n = Math.max(0.0, n - 0.032 * stepScale);
      }
      const freeRevRpm = IDLE_RPM + (n / 2.0) * (MAX_RPM - IDLE_RPM);
      if (currentGear === "N" || clutchEngage < 0.25) {
        const freeLerpRate = gasPressed ? 0.20 : 0.065;
        engineRpm += (freeRevRpm - engineRpm) * Math.min(1, freeLerpRate * stepScale);
      } else {
        const gearRatioFrac = Math.min(1.12, Math.abs(speed) / Math.max(1, activeGearSpec.maxSpeed));
        const wheelCoupledRpm = IDLE_RPM + gearRatioFrac * (MAX_RPM - IDLE_RPM);
        const blendedTargetRpm = freeRevRpm * (1 - clutchEngage) + wheelCoupledRpm * clutchEngage;
        engineRpm += (blendedTargetRpm - engineRpm) * Math.min(1, 0.22 * stepScale);
        n = Math.max(0, Math.min(2, ((engineRpm - IDLE_RPM) / (MAX_RPM - IDLE_RPM)) * 2));
      }

      // Lacak boost turbocharger & suara blow-off saat lepas gas di RPM tinggi
      const currentRpmNorm = Math.max(0, (engineRpm - IDLE_RPM) / (MAX_RPM - IDLE_RPM));
      if (gasPressed && currentRpmNorm > 0.35) {
        lastTurboBoost = Math.max(lastTurboBoost, currentRpmNorm);
      } else if (!gasPressed && prevGasPressed && lastTurboBoost > 0.42) {
        sfx.playTurboBlowoff(lastTurboBoost);
        lastTurboBoost = 0;
      } else if (!gasPressed) {
        lastTurboBoost = Math.max(0, lastTurboBoost - 0.03 * stepScale);
      }
    }

    // Akselerasi transmisi manual 6 gigi + kopling
    if (driveCoupled && gasPressed) {
      if (currentGear === "R") {
        if (speed > -MAX_REV_SPEED_KMH) {
          const revAccel = activeGearSpec.peakAccel * clutchEngage;
          speed = Math.max(-MAX_REV_SPEED_KMH, speed - revAccel * stepScale);
        }
        targetPitch = 0.015;
      } else {
        const gearMax = activeGearSpec.maxSpeed;
        const gearMin = activeGearSpec.minSpeed;
        if (speed < gearMax) {
          // Kurva torsi: berat/lugging jika gigi terlalu tinggi di kecepatan rendah, dan melandai menjelang redline gigi
          const luggingFactor = gearMin > 0 && speed < gearMin
            ? 0.26 + 0.74 * (Math.max(0, speed) / gearMin)
            : 1.0;
          const ceilingRatio = Math.max(0, speed) / gearMax;
          const redlineTaper = ceilingRatio > 0.86
            ? Math.max(0.08, 1.0 - ((ceilingRatio - 0.86) / 0.14) * 0.92)
            : 1.0;
          const accel = activeGearSpec.peakAccel * luggingFactor * redlineTaper * clutchEngage;
          speed = Math.min(gearMax, speed + accel * stepScale);
        }
        targetPitch = -0.015;
      }
    } else {
      const absSpd = Math.abs(speed);
      const aeroDrag = (absSpd > 170 ? 0.086 : absSpd > 100 ? 0.060 : absSpd > 46 ? 0.040 : 0.025) * stepScale;
      // Engine braking aktif saat gigi masuk dan kopling tidak diinjak
      const engBrake = driveCoupled && !gasPressed
        ? activeGearSpec.engineBrake * (0.45 + 0.55 * Math.min(1, absSpd / Math.max(1, activeGearSpec.maxSpeed))) * clutchEngage * stepScale
        : 0;
      const totalDecel = aeroDrag + engBrake;
      if (speed > 0) speed = Math.max(0, speed - totalDecel);
      else if (speed < 0) speed = Math.min(0, speed + totalDecel);
    }

    // Pengereman progresif lebih pakem di kecepatan tinggi + suara rem angin (air brake)
    if (remPressed) {
      const absSpd = Math.abs(speed);
      const speedBrakeScale =
        absSpd > 190 ? 2.55 :
        absSpd > 140 ? 2.15 :
        absSpd > 90  ? 1.72 :
        absSpd > 45  ? 1.32 : 1.08;
      const baseBrake = weatherRainIntensity > 0.4 ? 0.62 : 0.80;
      const brakePower = baseBrake * speedBrakeScale * stepScale;
      if (speed > 0) {
        const prevSpd = speed;
        speed = Math.max(0, speed - brakePower);
        highSpeedBrakeAccum += (prevSpd - speed);
        targetPitch = Math.min(0.032, 0.016 + (absSpd / 250) * 0.016);
      } else if (speed < 0) {
        const prevSpd = speed;
        speed = Math.min(0, speed + brakePower);
        highSpeedBrakeAccum += (speed - prevSpd);
        targetPitch = -0.022;
      }
    } else if (prevRemPressed && highSpeedBrakeAccum > 16) {
      sfx.playAirBrakeRelease(Math.min(1, highSpeedBrakeAccum / 72));
      highSpeedBrakeAccum = 0;
    } else if (Math.abs(speed) < 0.5) {
      highSpeedBrakeAccum = 0;
    }

    prevRemPressed = remPressed;
    prevGasPressed = gasPressed;

    speed = Math.max(-MAX_REV_SPEED_KMH, Math.min(MAX_SPEED_KMH, speed));
    jarum = (currentGear === "N" || koplingPressed) ? (n / 2) * SPEEDO_DISPLAY_MAX : Math.abs(speed);
    const busPitchLerp = 1 - Math.pow(1 - 0.12, stepScale);
    bus.pitch += (targetPitch - bus.pitch) * busPitchLerp;

    const linearDelta = speed * WORLD_PX_PER_KMH * stepScale;
    bus.x += linearDelta;

    const angularDelta = linearDelta / WHEEL_RADIUS;
    bus.rearAngle += angularDelta;
    bus.frontAngle += angularDelta;

    const roadInfo = getRoadAtX(bus.x, LEFT_LANE_OFFSETS[0]);
    bus.y = roadInfo.y;
    bus.angle = roadInfo.angle;

    updateBusStopBoarding();
    updateGasStationRefueling(dt);
    updateNpcTraffic(dt, stepScale);
    checkTrafficViolations();

    const cosA = Math.cos(bus.angle);
    const sinA = Math.sin(bus.angle);
    const exhaustX = bus.x - 121 * cosA + 8 * sinA;
    const exhaustY = bus.y - 121 * sinA - 8 * cosA;

    const scaleProb = (p) => 1 - Math.pow(1 - p, stepScale);
    if (!ss) {
      if (Math.abs(speed) > 1.0) {
        if (Math.random() < scaleProb(0.55)) {
          spawnSmoke(exhaustX, exhaustY, 2.2, 4.0, -2.2, -0.8, -0.4, 0.3, 0.42);
        }
      } else if (N && n > 0.1) {
        if (Math.random() < scaleProb(0.65)) {
          spawnSmoke(exhaustX, exhaustY, 2.2, 4.0, -2.5, -1.0, -0.5, 0.4, 0.52);
        }
      } else if (Math.abs(speed) < 0.5) {
        if (Math.random() < scaleProb(0.25)) {
          spawnSmoke(exhaustX, exhaustY, 1.6, 3.0, -1.4, -0.5, -0.3, 0.2, 0.28);
        }
      }
    }

    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.x += p.vx * stepScale;
      p.y += p.vy * stepScale;
      p.r += 0.06 * stepScale;
      p.life += dt;
      if (p.life >= p.maxLife) particles.splice(i, 1);
    }

    sfx.updateRunningHum();
  }

  // =========================================================================
  // 11. RESPONSIVE HUD LAYOUT (PORTRAIT & LANDSCAPE)
  // =========================================================================
  function computeHudLayout(w, h) {
    const isPortrait = getEffectivePortrait(w, h);
    const pad = isPortrait ? Math.max(10, Math.round(w * 0.028)) : Math.max(18, Math.round(w * 0.025));
    const bottomPad = isPortrait ? Math.max(16, Math.round(h * 0.022)) : Math.max(14, Math.round(h * 0.032));

    const pedalW = isPortrait
      ? Math.round(Math.min(48, Math.max(38, w * 0.112)))
      : Math.round(Math.min(54, Math.max(42, h * 0.132)));
    const pedalH = Math.round(pedalW * 1.72);

    const btnSize = isPortrait
      ? Math.round(Math.min(38, Math.max(32, w * 0.09)))
      : Math.round(Math.min(42, Math.max(34, h * 0.102)));

    const shifterW = isPortrait
      ? Math.round(Math.min(82, Math.max(66, w * 0.195)))
      : Math.round(Math.min(96, Math.max(76, h * 0.22)));

    const gap = isPortrait ? 5 : 9;

    // 1. Kiri Bawah: Pedal REM (paling pinggir kiri) + Pedal KOPLING di sampingnya + Tombol Klakson di atas REM
    const rem = { x: pad, y: h - bottomPad - pedalH, w: pedalW, h: pedalH };
    const kopling = { x: rem.x + pedalW + gap, y: h - bottomPad - pedalH, w: pedalW, h: pedalH };
    const hornBtn = {
      x: rem.x + (pedalW - btnSize) / 2,
      y: rem.y - gap - btnSize,
      w: btnSize,
      h: btnSize,
    };

    // 2. Kanan Bawah: Pedal GAS + Tombol ON/OFF Mesin tepat di atas GAS
    const gas = { x: w - pad - pedalW, y: h - bottomPad - pedalH, w: pedalW, h: pedalH };
    const ssBtn = {
      x: gas.x + (pedalW - btnSize) / 2,
      y: gas.y - gap - btnSize,
      w: btnSize,
      h: btnSize,
    };

    // 3. Area Tengah Bawah: Speedometer + Persneling H-Gate 6 Gigi
    const innerLeft = kopling.x + kopling.w + gap;
    const innerRight = gas.x - gap;

    const shifter = {
      x: innerRight - shifterW,
      y: gas.y,
      w: shifterW,
      h: pedalH,
    };

    // Tombol PINTU tepat di atas persneling (sejajar rapi dengan tombol klakson & power)
    const doorBtn = {
      x: shifter.x + (shifterW - btnSize) / 2,
      y: shifter.y - gap - btnSize,
      w: btnSize,
      h: btnSize,
    };

    const spmMaxW = Math.max(74, shifter.x - gap - innerLeft);
    const spmTargetW = isPortrait
      ? Math.min(118, spmMaxW)
      : Math.min(144, spmMaxW);
    const spmW = Math.round(spmTargetW);
    const spmH = Math.round(Math.min(pedalH, spmW * 0.54));

    const midSpaceLeft = innerLeft;
    const midSpaceRight = shifter.x - gap;
    const spmX = midSpaceLeft + Math.max(0, (midSpaceRight - midSpaceLeft - spmW) / 2);
    const spmY = h - bottomPad - spmH;

    const spm = { x: spmX, y: spmY, w: spmW, h: spmH };

    // 4. HUD atas: saat landscape dibatasi lebarnya agar ringkas seperti mode potret (tidak memanjang)
    const topBarW = isPortrait ? w - 24 : Math.min(430, Math.max(336, w - 24));
    const topBarX = isPortrait ? 12 : (w - topBarW) / 2;
    const topBarY = 12;
    const topBarH = 46;

    const menuBtn = { x: topBarX + topBarW - 38, y: topBarY, w: 38, h: topBarH };
    const timeBtn = { x: menuBtn.x - 40, y: topBarY, w: 40, h: topBarH };
    const orientBtn = { x: timeBtn.x - 40, y: topBarY, w: 40, h: topBarH };

    return {
      isPortrait,
      topBar: { x: topBarX, y: topBarY, w: topBarW, h: topBarH },
      kopling,
      rem,
      horn: hornBtn,
      gas,
      shifter,
      door: doorBtn,
      spm,
      ss: ssBtn,
      orientBtn,
      timeBtn,
      menuBtn,
    };
  }

  // =========================================================================
  // 12. VECTOR HUD DRAWING HELPERS (MODE GELAP TRANSPARAN / FROSTED DARK)
  // =========================================================================
  function drawVectorPedal(rect, label, pressed, accentColor) {
    ctx.save();
    const pressOffset = pressed ? 3 : 0;
    ctx.translate(rect.x, rect.y + pressOffset);

    ctx.fillStyle = "rgba(2, 6, 23, 0.36)";
    ctx.beginPath();
    ctx.roundRect(1, 3 - pressOffset * 0.5, rect.w, rect.h, 12);
    ctx.fill();

    ctx.fillStyle = pressed ? "rgba(30, 41, 59, 0.90)" : "rgba(15, 23, 42, 0.64)";
    ctx.beginPath();
    ctx.roundRect(0, 0, rect.w, rect.h, 12);
    ctx.fill();

    ctx.lineWidth = 1.6;
    ctx.strokeStyle = pressed ? accentColor : "rgba(148, 163, 184, 0.35)";
    ctx.stroke();

    ctx.fillStyle = pressed ? accentColor : "rgba(226, 232, 240, 0.34)";
    const barW = rect.w * 0.54;
    const barX = (rect.w - barW) / 2;
    for (let y = 14; y < rect.h - 24; y += 11) {
      ctx.beginPath();
      ctx.roundRect(barX, y, barW, 3.5, 2);
      ctx.fill();
    }

    ctx.fillStyle = pressed ? accentColor : "#f8fafc";
    ctx.font = "600 9.5px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText(label, rect.w / 2, rect.h - 6);

    ctx.restore();
  }

  function drawVectorButton(rect, active, bgColor, borderColor, drawContentFn) {
    ctx.save();
    ctx.translate(rect.x, rect.y + (active ? 1.5 : 0));

    ctx.fillStyle = "rgba(2, 6, 23, 0.36)";
    ctx.beginPath();
    ctx.roundRect(1, 3, rect.w, rect.h, 11);
    ctx.fill();

    ctx.fillStyle = bgColor;
    ctx.beginPath();
    ctx.roundRect(0, 0, rect.w, rect.h, 11);
    ctx.fill();

    ctx.lineWidth = 1.6;
    ctx.strokeStyle = borderColor;
    ctx.stroke();

    drawContentFn(ctx, rect.w, rect.h);
    ctx.restore();
  }

  const H_GATE_CELLS = [
    { gear: "1", col: 0, row: 0 },
    { gear: "3", col: 1, row: 0 },
    { gear: "5", col: 2, row: 0 },
    { gear: "N", col: 3, row: 0 },
    { gear: "2", col: 0, row: 1 },
    { gear: "4", col: 1, row: 1 },
    { gear: "6", col: 2, row: 1 },
    { gear: "R", col: 3, row: 1 },
  ];

  function selectGearFromShifterPoint(px, py, rect) {
    const colW = rect.w / 4;
    const rowH = rect.h / 2;
    const col = Math.max(0, Math.min(3, Math.floor((px - rect.x) / colW)));
    const row = Math.max(0, Math.min(1, Math.floor((py - rect.y) / rowH)));
    const found = H_GATE_CELLS.find((c) => c.col === col && c.row === row);
    if (found) {
      setGear(found.gear, false);
    }
  }

  function drawPhysicsGearbox(rect) {
    ctx.save();
    ctx.translate(rect.x, rect.y);

    ctx.fillStyle = "rgba(2, 6, 23, 0.36)";
    ctx.beginPath();
    ctx.roundRect(1, 3, rect.w, rect.h, 12);
    ctx.fill();

    ctx.fillStyle = "rgba(15, 23, 42, 0.66)";
    ctx.beginPath();
    ctx.roundRect(0, 0, rect.w, rect.h, 12);
    ctx.fill();

    const activeSpec = GEAR_SPECS[currentGear] || GEAR_SPECS["N"];
    const activeAccent = activeSpec.color;
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = shifterDragging ? activeAccent : "rgba(148, 163, 184, 0.36)";
    ctx.stroke();

    const padX = Math.max(11, Math.round(rect.w * 0.15));
    const topY = 20;
    const botY = rect.h - 20;
    const midY = (topY + botY) * 0.5;
    const stepX = (rect.w - padX * 2) / 3;

    // Alur rel H-Gate cekung gelap dengan bingkai tipis (menyamai gaya visual automatic)
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(padX, midY);
    ctx.lineTo(padX + stepX * 3, midY);
    for (let c = 0; c < 4; c++) {
      const gx = padX + c * stepX;
      ctx.moveTo(gx, topY);
      ctx.lineTo(gx, botY);
    }
    ctx.strokeStyle = "rgba(148, 163, 184, 0.28)";
    ctx.lineWidth = 7.5;
    ctx.stroke();

    ctx.strokeStyle = "rgba(2, 6, 23, 0.72)";
    ctx.lineWidth = 5.5;
    ctx.stroke();

    // Takik (notch) tiap slot gigi & label bersih bergaya automatic
    H_GATE_CELLS.forEach((cell) => {
      const gx = padX + cell.col * stepX;
      const gy = cell.row === 0 ? topY : botY;
      const isSelected = currentGear === cell.gear;
      const cellSpec = GEAR_SPECS[cell.gear];

      ctx.fillStyle = isSelected ? cellSpec.color : "rgba(148, 163, 184, 0.35)";
      ctx.beginPath();
      ctx.roundRect(gx - 5, gy - 1.6, 10, 3.2, 1.6);
      ctx.fill();

      const labelY = cell.row === 0 ? 9.5 : rect.h - 9.5;
      ctx.fillStyle = isSelected ? cellSpec.color : "#94a3b8";
      ctx.font = isSelected
        ? "600 10.5px system-ui, -apple-system, sans-serif"
        : "500 9.5px system-ui, -apple-system, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(cell.gear, gx, labelY);
    });

    // Kenop tuas persneling bulat gelap dengan ring aksen & titik tengah (gaya automatic)
    const knobX = padX + Math.max(0, Math.min(3, shifterGateX)) * stepX;
    const knobY = topY + Math.max(0, Math.min(1, shifterGateY)) * (botY - topY);
    const knobR = Math.min(8.2, stepX * 0.43);

    ctx.fillStyle = "rgba(2, 6, 23, 0.55)";
    ctx.beginPath();
    ctx.arc(knobX + 1, knobY + 2, knobR, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#1e293b";
    ctx.beginPath();
    ctx.arc(knobX, knobY, knobR, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = activeAccent;
    ctx.lineWidth = 1.8;
    ctx.stroke();

    ctx.fillStyle = activeAccent;
    ctx.beginPath();
    ctx.arc(knobX, knobY, 2.3, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  function drawVectorSpeedometer(rect) {
    ctx.save();
    ctx.translate(rect.x, rect.y);

    ctx.fillStyle = "rgba(15, 23, 42, 0.68)";
    ctx.beginPath();
    ctx.roundRect(0, 0, rect.w, rect.h, 11);
    ctx.fill();

    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "rgba(148, 163, 184, 0.36)";
    ctx.stroke();

    if (koplingPressed) {
      ctx.fillStyle = "rgba(14, 116, 144, 0.85)";
      ctx.beginPath();
      ctx.roundRect(rect.w - 23, 4, 18, 14, 4);
      ctx.fill();
      ctx.fillStyle = "#e0f2fe";
      ctx.font = "700 7.5px system-ui, -apple-system, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("KPL", rect.w - 14, 11.2);
    }

    const cx = rect.w * 0.5;
    const cy = rect.h - 6;
    const rad = Math.min(rect.w * 0.43, rect.h - 11);

    ctx.strokeStyle = "rgba(203, 213, 225, 0.32)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, rad, Math.PI, 0, false);
    ctx.stroke();

    const totalTicks = 25;
    ctx.font = "500 5.5px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    for (let i = 0; i <= totalTicks; i++) {
      const ang = Math.PI + (i / totalTicks) * Math.PI;
      const isMajor = i % 5 === 0;
      const isRedZone = i >= 20;

      ctx.strokeStyle = isRedZone ? "#f87171" : isMajor ? "#f8fafc" : "rgba(203, 213, 225, 0.38)";
      ctx.lineWidth = isMajor ? 1.4 : 0.8;

      const innerTick = rad - (isMajor ? 4.5 : 2.5);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * innerTick, cy + Math.sin(ang) * innerTick);
      ctx.lineTo(cx + Math.cos(ang) * rad, cy + Math.sin(ang) * rad);
      ctx.stroke();

      if (isMajor && rect.w >= 102) {
        const val = i * 10;
        const labelR = rad - 10;
        const lx = cx + Math.cos(ang) * labelR;
        const ly = cy + Math.sin(ang) * labelR;
        ctx.fillStyle = isRedZone ? "#f87171" : "#e2e8f0";
        ctx.fillText(`${val}`, lx, ly);
      }
    }

    const kmh = Math.min(250, Math.round(Math.abs(speed)));
    ctx.fillStyle = "#f8fafc";
    ctx.font = `600 ${Math.max(9, Math.round(rect.h * 0.23))}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(`${kmh}`, cx, cy - rad * 0.36);

    ctx.fillStyle = "#94a3b8";
    ctx.font = "500 5.8px system-ui, -apple-system, sans-serif";
    ctx.fillText("KM/H", cx, cy - rad * 0.13);

    const ratio = Math.max(0, Math.min(1, jarum / SPEEDO_DISPLAY_MAX));
    const needleAng = Math.PI + ratio * Math.PI;

    ctx.strokeStyle = "#f87171";
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(needleAng) * (rad - 3), cy + Math.sin(needleAng) * (rad - 3));
    ctx.stroke();

    ctx.fillStyle = "#f8fafc";
    ctx.beginPath();
    ctx.arc(cx, cy, 3, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  // HUD keterangan atas responsif — Saat landscape dibuat ringkas seperti potret (tidak memanjang)
  function drawTopInfoHud(w, lighting, hudLayout = null) {
    const isPortrait = hudLayout ? hudLayout.isPortrait : getEffectivePortrait(w, viewH);
    const bar = hudLayout && hudLayout.topBar
      ? hudLayout.topBar
      : (() => {
          const topBarW = isPortrait ? w - 24 : Math.min(430, Math.max(336, w - 24));
          const topBarX = isPortrait ? 12 : (w - topBarW) / 2;
          return { x: topBarX, y: 12, w: topBarW, h: 46 };
        })();

    const isNarrow = bar.w < 540;
    const isUltraNarrow = bar.w < 400;
    const zoneLabel = getCurrentRegionLabel(bus.x);
    const nextStop = getNextUnservedStop();
    const distKm = Math.max(0, (nextStop.x - bus.x) / PX_PER_KM);
    const distStr = distKm < 1.0 ? `${Math.round(distKm * 1000)}m` : `${distKm.toFixed(1)}km`;

    const weatherIcon =
      weatherState === "RAIN" ? "🌧️ Hujan" : weatherState === "CLOUDY" ? "☁️ Mendung" : "☀️ Cerah";
    const timeIcon =
      settings.timeMode === "MORNING"
        ? "🌅"
        : settings.timeMode === "AFTERNOON"
          ? "☀️"
          : settings.timeMode === "EVENING"
            ? "🌇"
            : settings.timeMode === "NIGHT"
              ? "🌙"
              : lighting.lampsOn
                ? "🌙"
                : "🌤️";

    ctx.save();
    const pillX = bar.x;
    const pillY = bar.y;
    const pillW = bar.w;
    const pillH = bar.h;

    // Latar pill gelap transparan (Frosted Dark Glass)
    ctx.fillStyle = "rgba(15, 23, 42, 0.68)";
    ctx.beginPath();
    ctx.roundRect(pillX, pillY, pillW, pillH, 14);
    ctx.fill();
    ctx.strokeStyle = "rgba(148, 163, 184, 0.34)";
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Area teks lega (dikurangi ruang tombol Orientasi, Day-Night & Menu di ujung kanan = 126px)
    const contentLeft = pillX + (isUltraNarrow ? 8 : 14);
    const contentRight = pillX + pillW - 126;
    const contentW = Math.max(120, contentRight - contentLeft);

    const fontSize = isUltraNarrow ? 9.5 : isNarrow ? 10.5 : 11.5;
    ctx.textBaseline = "middle";

    const colLeftMaxW = contentW * 0.34;
    const colCenterMaxW = contentW * 0.30;
    const colRightMaxW = contentW * 0.34;
    const centerX = contentLeft + contentW * 0.50;

    // Baris 1: Saldo Uang (kiri), Penumpang & BBM (tengah), Tilang (kanan)
    const row1Y = pillY + 15;
    const fuelPct = Math.round(fuel);
    const fuelColor = fuelPct <= 18 ? "#f87171" : fuelPct <= 35 ? "#fbbf24" : "#34d399";

    ctx.font = `600 ${fontSize}px system-ui, -apple-system, sans-serif`;
    ctx.fillStyle = money < 0 ? "#f87171" : "#34d399";
    ctx.textAlign = "left";
    ctx.fillText(`💰 ${formatRupiah(money)}`, contentLeft, row1Y, colLeftMaxW);

    ctx.fillStyle = fuelColor;
    ctx.textAlign = "center";
    ctx.fillText(
      isNarrow ? `👥${passengers}/${MAX_PASSENGERS} • ⛽${fuelPct}%` : `👥 ${passengers}/${MAX_PASSENGERS} • ⛽ ${fuelPct}%`,
      centerX,
      row1Y,
      colCenterMaxW * 1.18
    );

    ctx.fillStyle = ticketsCount > 0 ? "#f87171" : "#cbd5e1";
    ctx.textAlign = "right";
    ctx.fillText(`🎫 Tilang: ${ticketsCount}`, contentRight, row1Y, colRightMaxW);

    // Baris 2: Zona Bioma (kiri), Jarak Halte (tengah), Jam & Cuaca (kanan)
    const row2Y = pillY + 33;
    ctx.font = `500 ${fontSize - 0.5}px system-ui, -apple-system, sans-serif`;
    ctx.fillStyle = "#e2e8f0";
    ctx.textAlign = "left";
    ctx.fillText(`📍 ${zoneLabel}`, contentLeft, row2Y, colLeftMaxW);

    ctx.fillStyle = "#fbbf24";
    ctx.textAlign = "center";
    ctx.fillText(`🚏 Halte: ${distStr}`, centerX, row2Y, colCenterMaxW);

    ctx.fillStyle = "#cbd5e1";
    ctx.textAlign = "right";
    ctx.fillText(
      isNarrow ? `${lighting.clockStr} • ${weatherIcon}` : `${lighting.clockStr} ${lighting.timeTag} • ${weatherIcon}`,
      contentRight,
      row2Y,
      colRightMaxW
    );

    // Garis pemisah 0 (sebelum Tombol Orientasi Layar)
    const orientDivX = pillX + pillW - 120;
    ctx.strokeStyle = "rgba(148, 163, 184, 0.22)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(orientDivX, pillY + 8);
    ctx.lineTo(orientDivX, pillY + pillH - 8);
    ctx.stroke();

    // Tombol Cepat Orientasi Layar (AUTO / LAND / PORT)
    const orientCx = orientDivX + 20;
    ctx.fillStyle = "#f8fafc";
    ctx.font = "600 12px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("🔄", orientCx, pillY + 18);

    ctx.font = "600 7px system-ui, -apple-system, sans-serif";
    const shortOrient =
      settings.orientationMode === "LANDSCAPE"
        ? "LAND"
        : settings.orientationMode === "PORTRAIT"
          ? "PORT"
          : "AUTO";
    ctx.fillText(shortOrient, orientCx, pillY + 35);

    // Garis pemisah 1 (sebelum Tombol Day-Night Cycle)
    const timeDivX = pillX + pillW - 80;
    ctx.strokeStyle = "rgba(148, 163, 184, 0.22)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(timeDivX, pillY + 8);
    ctx.lineTo(timeDivX, pillY + pillH - 8);
    ctx.stroke();

    // Tombol Cepat Pengaturan Day-Night Cycle di HUD atas
    const timeCx = timeDivX + 20;
    ctx.font = "600 13px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(timeIcon, timeCx, pillY + 18);

    ctx.fillStyle = "#f8fafc";
    ctx.font = "600 7.5px system-ui, -apple-system, sans-serif";
    const shortTimeMode =
      settings.timeMode === "REALTIME"
        ? "AUTO"
        : settings.timeMode === "MORNING"
          ? "PAGI"
          : settings.timeMode === "AFTERNOON"
            ? "SIANG"
            : settings.timeMode === "EVENING"
              ? "SORE"
              : "MALAM";
    ctx.fillText(shortTimeMode, timeCx, pillY + 35);

    // Garis pemisah 2 (sebelum Tombol Menu/Jeda)
    const divX = pillX + pillW - 40;
    ctx.strokeStyle = "rgba(148, 163, 184, 0.22)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(divX, pillY + 8);
    ctx.lineTo(divX, pillY + pillH - 8);
    ctx.stroke();

    // Ikon Menu / Pause (☰) terang tajam di atas HUD gelap
    const iconCx = divX + 20;
    const iconCy = pillY + pillH / 2;
    ctx.strokeStyle = "#f8fafc";
    ctx.lineWidth = 1.8;
    ctx.lineCap = "round";
    for (let dy = -5; dy <= 5; dy += 5) {
      ctx.beginPath();
      ctx.moveTo(iconCx - 7, iconCy + dy);
      ctx.lineTo(iconCx + 7, iconCy + dy);
      ctx.stroke();
    }

    // Banner Peringatan Lampu Merah / Halte / Toast
    const nearestTlSlot = Math.round((bus.x - FIRST_TRAFFIC_LIGHT_X) / TRAFFIC_LIGHT_INTERVAL);
    const tl = getTrafficLightAtSlot(nearestTlSlot);
    const approachingRedLight =
      tl && !tl.violated && tl.state === "RED" && bus.x < tl.stopLineX && tl.stopLineX - bus.x < 360;

    const nearUnservedStop = !nextStop.served && Math.abs(bus.x - nextStop.x) < 260;

    let bannerMsg = "";
    let bannerBg = toastBgColor;
    if (isRefueling) {
      bannerMsg = `⛽ MENGISI BBM... ${Math.round(fuel)}% • Saldo: ${formatRupiah(money)}`;
      bannerBg = "rgba(2, 132, 199, 0.92)";
    } else if (toastTimer > 0 && toastText) {
      bannerMsg = toastText;
    } else if (doorOpen && Math.abs(speed) > 10) {
      bannerMsg = "⚠️ PINTU TERBUKA! Tutup pintu (tombol PINTU / [O]) demi keselamatan!";
      bannerBg = "rgba(217, 119, 6, 0.92)";
    } else if (approachingRedLight) {
      bannerMsg = "🚦 LAMPU MERAH! Berhenti sebelum Zebra Cross atau kena Tilang!";
      bannerBg = "rgba(220, 38, 38, 0.90)";
    } else if (nearUnservedStop) {
      bannerMsg = doorOpen
        ? `🚏 ${nextStop.name}: Pintu terbuka! Pelankan bus hingga berhenti.`
        : `🚏 ${nextStop.name}! Berhenti & buka PINTU (${nextStop.waitCount} menunggu)`;
      bannerBg = "rgba(5, 150, 105, 0.90)";
    }

    if (bannerMsg) {
      ctx.font = `600 ${isNarrow ? 11 : 12}px system-ui, sans-serif`;
      const bw = Math.min(w - 24, ctx.measureText(bannerMsg).width + 26);
      const bx = (w - bw) / 2;
      const by = pillY + pillH + 8;
      ctx.fillStyle = bannerBg;
      ctx.beginPath();
      ctx.roundRect(bx, by, bw, 28, 14);
      ctx.fill();

      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.fillText(bannerMsg, w / 2, by + 14.5, bw - 16);
    }

    ctx.restore();
  }

  // =========================================================================
  // 13. MAIN MENU, PAUSE MENU, PENGATURAN & LOAD/SAVE (MODE GELAP TRANSPARAN)
  // =========================================================================
  function registerMenuButton(id, x, y, w, h) {
    menuButtons.push({ id, x, y, w, h });
  }

  function drawStyledMenuButton(id, x, y, w, h, label, subLabel, variant = "secondary") {
    registerMenuButton(id, x, y, w, h);
    const isHovered = hoveredButtonId === id;
    const isShort = h < 42;

    ctx.save();
    ctx.translate(x, y + (isHovered ? -1 : 0));

    // Soft Shadow
    ctx.fillStyle = "rgba(2, 6, 23, 0.38)";
    ctx.beginPath();
    ctx.roundRect(1, 3, w, h, isShort ? 11 : 14);
    ctx.fill();

    // Dark Transparent Glass Fill
    ctx.fillStyle =
      variant === "primary"
        ? isHovered
          ? "rgba(6, 78, 59, 0.88)"
          : "rgba(6, 78, 59, 0.72)"
        : variant === "danger"
          ? isHovered
            ? "rgba(127, 29, 29, 0.88)"
            : "rgba(127, 29, 29, 0.72)"
          : isHovered
            ? "rgba(30, 41, 59, 0.88)"
            : "rgba(15, 23, 42, 0.68)";
    ctx.beginPath();
    ctx.roundRect(0, 0, w, h, isShort ? 11 : 14);
    ctx.fill();

    ctx.lineWidth = isHovered ? 2.0 : 1.4;
    ctx.strokeStyle =
      variant === "primary"
        ? "#34d399"
        : variant === "danger"
          ? "#f87171"
          : isHovered
            ? "#34d399"
            : "rgba(148, 163, 184, 0.36)";
    ctx.stroke();

    ctx.fillStyle =
      variant === "primary" ? "#6ee7b7" : variant === "danger" ? "#fca5a5" : "#f8fafc";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    if (subLabel) {
      ctx.font = `600 ${isShort ? 13.5 : 15}px system-ui, -apple-system, sans-serif`;
      ctx.fillText(label, w / 2, h * 0.37, w - 20);
      ctx.fillStyle = "#cbd5e1";
      ctx.font = `500 ${isShort ? 10 : 11}px system-ui, -apple-system, sans-serif`;
      ctx.fillText(subLabel, w / 2, h * 0.71, w - 20);
    } else {
      ctx.font = `600 ${isShort ? 13.5 : 15}px system-ui, -apple-system, sans-serif`;
      ctx.fillText(label, w / 2, h / 2, w - 20);
    }

    ctx.restore();
  }

  function drawModalPanel(w, h, title, subtitle) {
    const panelW = Math.min(440, w - 24);
    const panelH = Math.min(435, h - 20);
    const px = (w - panelW) / 2;
    const py = (h - panelH) / 2;
    const isCompact = panelH < 400;

    ctx.save();
    ctx.fillStyle = "rgba(2, 6, 23, 0.42)";
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = "rgba(15, 23, 42, 0.78)";
    ctx.beginPath();
    ctx.roundRect(px, py, panelW, panelH, isCompact ? 16 : 20);
    ctx.fill();

    ctx.lineWidth = 1.6;
    ctx.strokeStyle = "rgba(148, 163, 184, 0.38)";
    ctx.stroke();

    const titleY = py + (isCompact ? 20 : 28);
    ctx.fillStyle = "#f8fafc";
    ctx.font = `600 ${isCompact ? 16 : 19}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(title, w / 2, titleY, panelW - 24);

    if (subtitle) {
      const subY = py + (isCompact ? 37 : 48);
      ctx.fillStyle = "#cbd5e1";
      ctx.font = `500 ${isCompact ? 10.5 : 11.5}px system-ui, -apple-system, sans-serif`;
      ctx.fillText(subtitle, w / 2, subY, panelW - 24);
    }

    ctx.restore();

    const contentTop = py + (isCompact ? 50 : 68);
    const footerBtnH = isCompact ? 36 : 44;
    const footerBottomPad = isCompact ? 10 : 14;
    const footerBtnY = py + panelH - footerBottomPad - footerBtnH;
    const contentBottom = footerBtnY - (isCompact ? 8 : 12);

    return {
      px,
      py,
      panelW,
      panelH,
      isCompact,
      contentTop,
      contentBottom,
      footerBtnY,
      footerBtnH,
    };
  }

  function drawSettingsModal(w, h) {
    const {
      px,
      panelW,
      isCompact,
      contentTop,
      contentBottom,
      footerBtnY,
      footerBtnH,
    } = drawModalPanel(
      w,
      h,
      "⚙️ PENGATURAN",
      "Sesuaikan audio, lalu lintas, waktu & cuaca permainan"
    );

    const timeLabels = {
      REALTIME: "REAL-TIME",
      MORNING: "PAGI",
      AFTERNOON: "SIANG",
      EVENING: "SORE",
      NIGHT: "MALAM",
    };

    const rows = [
      {
        id: "set_bgm",
        title: "Musik Latar (BGM)",
        desc: "Melodi latar lembut saat berkendara",
        value: settings.bgmEnabled ? "AKTIF" : "MATI",
        active: settings.bgmEnabled,
      },
      {
        id: "set_sfx",
        title: "Efek Suara (SFX)",
        desc: "Suara mesin diesel, klakson & bel halte",
        value: settings.sfxEnabled ? "AKTIF" : "MATI",
        active: settings.sfxEnabled,
      },
      {
        id: "set_time",
        title: "Day-Night Cycle",
        desc: "Pilih waktu Real-Time, Pagi, Siang, Sore, Malam",
        value: timeLabels[settings.timeMode] || "REAL-TIME",
        active: true,
      },
      {
        id: "set_orientation",
        title: "Orientasi Layar",
        desc: "Otomatis, Landscape (Mendatar), atau Portrait (Tegak)",
        value:
          settings.orientationMode === "LANDSCAPE"
            ? "LANDSCAPE"
            : settings.orientationMode === "PORTRAIT"
              ? "PORTRAIT"
              : "OTOMATIS",
        active: true,
      },
      {
        id: "set_traffic",
        title: "Kepadatan Lalu Lintas",
        desc: "Jumlah kendaraan NPC (Mobil, Truk, Motor, Bus)",
        value: settings.trafficDensity,
        active: true,
      },
      {
        id: "set_weather",
        title: "Mode Cuaca",
        desc: "Otomatis mengikuti siklus cerah-mendung-hujan",
        value:
          settings.weatherMode === "AUTO"
            ? "OTOMATIS"
            : settings.weatherMode === "CLEAR"
              ? "CERAH"
              : "HUJAN",
        active: true,
      },
    ];

    const rowX = px + (isCompact ? 14 : 18);
    const rowW = panelW - (isCompact ? 28 : 36);
    const gap = isCompact ? 5 : 8;
    const availH = contentBottom - contentTop;
    const rowH = Math.max(32, Math.floor((availH - gap * (rows.length - 1)) / rows.length));
    let curY = contentTop;

    rows.forEach((r) => {
      registerMenuButton(r.id, rowX, curY, rowW, rowH);
      const isHovered = hoveredButtonId === r.id;

      ctx.save();
      ctx.fillStyle = isHovered ? "rgba(30, 41, 59, 0.88)" : "rgba(15, 23, 42, 0.62)";
      ctx.beginPath();
      ctx.roundRect(rowX, curY, rowW, rowH, 11);
      ctx.fill();
      ctx.strokeStyle = isHovered ? "#34d399" : "rgba(148, 163, 184, 0.30)";
      ctx.lineWidth = 1.2;
      ctx.stroke();

      const badgeW = isCompact ? 78 : 88;
      const badgeH = isCompact ? 22 : 26;
      const badgeX = rowX + rowW - badgeW - 10;
      const badgeY = curY + (rowH - badgeH) / 2;
      const textMaxW = Math.max(80, badgeX - (rowX + 12) - 8);

      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#f8fafc";
      ctx.font = `600 ${isCompact ? 11.5 : 12.5}px system-ui, -apple-system, sans-serif`;
      ctx.fillText(r.title, rowX + 12, curY + rowH * 0.35, textMaxW);

      ctx.fillStyle = "#cbd5e1";
      ctx.font = `500 ${isCompact ? 9 : 10}px system-ui, -apple-system, sans-serif`;
      ctx.fillText(r.desc, rowX + 12, curY + rowH * 0.72, textMaxW);

      ctx.fillStyle = r.active ? "rgba(6, 78, 59, 0.85)" : "rgba(51, 65, 85, 0.75)";
      ctx.beginPath();
      ctx.roundRect(badgeX, badgeY, badgeW, badgeH, 8);
      ctx.fill();
      ctx.strokeStyle = r.active ? "#34d399" : "#64748b";
      ctx.lineWidth = 1.2;
      ctx.stroke();

      ctx.fillStyle = r.active ? "#6ee7b7" : "#cbd5e1";
      ctx.font = `600 ${isCompact ? 9.5 : 10.5}px system-ui, -apple-system, sans-serif`;
      ctx.textAlign = "center";
      ctx.fillText(r.value, badgeX + badgeW / 2, badgeY + badgeH / 2);

      ctx.restore();
      curY += rowH + gap;
    });

    drawStyledMenuButton(
      "modal_close",
      rowX,
      footerBtnY,
      rowW,
      footerBtnH,
      "✓ SELESAI & TUTUP",
      null,
      "primary"
    );
  }

  function drawSaveLoadModal(w, h, mode) {
    const isLoad = mode === "LOAD";
    const {
      px,
      panelW,
      isCompact,
      contentTop,
      contentBottom,
      footerBtnY,
      footerBtnH,
    } = drawModalPanel(
      w,
      h,
      isLoad ? "📂 LOAD SAVE GAME" : "💾 SIMPAN PERMAINAN",
      isLoad ? "Pilih slot data perjalanan yang ingin dimuat" : "Pilih slot untuk menyimpan progres perjalanan"
    );

    const saves = getAllSaves();
    const slotDefs = isLoad
      ? [
          { key: "auto", label: "AUTO SAVE" },
          { key: "1", label: "SLOT 1" },
          { key: "2", label: "SLOT 2" },
          { key: "3", label: "SLOT 3" },
        ]
      : [
          { key: "1", label: "SLOT 1" },
          { key: "2", label: "SLOT 2" },
          { key: "3", label: "SLOT 3" },
        ];

    const rowX = px + (isCompact ? 14 : 18);
    const rowW = panelW - (isCompact ? 28 : 36);
    const gap = isCompact ? 6 : 10;
    const availH = contentBottom - contentTop;
    const rowH = Math.max(38, Math.floor((availH - gap * (slotDefs.length - 1)) / slotDefs.length));
    let curY = contentTop;

    slotDefs.forEach((s) => {
      const data = saves[s.key];
      const btnId = isLoad ? `load_slot_${s.key}` : `save_slot_${s.key}`;
      registerMenuButton(btnId, rowX, curY, rowW, rowH);
      const isHovered = hoveredButtonId === btnId;

      ctx.save();
      ctx.fillStyle = isHovered ? "rgba(30, 41, 59, 0.88)" : "rgba(15, 23, 42, 0.62)";
      ctx.beginPath();
      ctx.roundRect(rowX, curY, rowW, rowH, 11);
      ctx.fill();
      ctx.strokeStyle = isHovered ? "#34d399" : data ? "#34d399" : "rgba(148, 163, 184, 0.30)";
      ctx.lineWidth = 1.4;
      ctx.stroke();

      const topLineY = curY + (rowH < 46 ? rowH * 0.34 : 19);
      const botLineY = curY + (rowH < 46 ? rowH * 0.71 : 38);

      ctx.textAlign = "left";
      ctx.textBaseline = "middle";

      ctx.fillStyle = data ? "#6ee7b7" : "#94a3b8";
      ctx.font = `600 ${isCompact ? 11 : 12}px system-ui, -apple-system, sans-serif`;
      ctx.fillText(s.label, rowX + 12, topLineY);

      if (data) {
        ctx.fillStyle = "#f8fafc";
        ctx.font = `600 ${isCompact ? 11 : 12}px system-ui, -apple-system, sans-serif`;
        ctx.fillText(
          `${formatRupiah(data.money)} • 👥 ${data.passengers} • ${data.distanceKm || "0.0"} km`,
          rowX + 12,
          botLineY,
          rowW - 24
        );

        ctx.textAlign = "right";
        ctx.fillStyle = "#cbd5e1";
        ctx.font = `500 ${isCompact ? 9.5 : 10.5}px system-ui, -apple-system, sans-serif`;
        ctx.fillText(data.savedAt || "", rowX + rowW - 12, topLineY);
      } else {
        ctx.fillStyle = "#94a3b8";
        ctx.font = `500 ${isCompact ? 10.5 : 11.5}px system-ui, -apple-system, sans-serif`;
        ctx.fillText("Kosong — Belum ada data tersimpan", rowX + 12, botLineY, rowW - 24);
      }

      ctx.restore();
      curY += rowH + gap;
    });

    drawStyledMenuButton(
      "modal_close",
      rowX,
      footerBtnY,
      rowW,
      footerBtnH,
      "BATAL / KEMBALI",
      null,
      "secondary"
    );
  }

  function drawMainMenuOverlay(w, h, lighting) {
    menuButtons = [];

    if (activeModal === "SETTINGS") {
      drawSettingsModal(w, h);
      return;
    }
    if (activeModal === "LOAD") {
      drawSaveLoadModal(w, h, "LOAD");
      return;
    }

    ctx.save();
    // Backdrop gelap transparan lembut di atas pemandangan game live agar teks selalu kontras & terbaca
    ctx.fillStyle = "rgba(2, 6, 23, 0.42)";
    ctx.fillRect(0, 0, w, h);

    const isPortrait = h > w;
    const isShortLandscape = !isPortrait && h < 420;
    const centerX = w / 2;
    const titleY = isPortrait ? h * 0.22 : isShortLandscape ? Math.max(66, h * 0.19) : h * 0.23;

    // Pill Jam & Mode Waktu di bagian atas Main Menu (Mode Gelap Transparan)
    const clockBadge = `🕒 ${lighting.clockStr} (${lighting.timeTag})`;
    ctx.font = "600 11.5px system-ui, -apple-system, sans-serif";
    const cbW = ctx.measureText(clockBadge).width + 24;
    const badgeY = titleY - (isShortLandscape ? 46 : 58);
    ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
    ctx.beginPath();
    ctx.roundRect(centerX - cbW / 2, badgeY, cbW, 24, 12);
    ctx.fill();
    ctx.strokeStyle = "rgba(148, 163, 184, 0.36)";
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.fillStyle = "#f8fafc";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(clockBadge, centerX, badgeY + 12);

    // Judul Utama Game: BMS TRANS 2D + Tulisan Kecil SIMULATOR di bawahnya
    ctx.save();
    ctx.fillStyle = "#ffffff";
    ctx.font = `600 ${isPortrait ? 31 : isShortLandscape ? 28 : 40}px system-ui, -apple-system, sans-serif`;
    ctx.fillText("BMS TRANS 2D", centerX, titleY, w - 32);
    ctx.restore();

    // Tulisan kecil "SIMULATOR" tepat di bawah judul game
    const simY = titleY + (isPortrait ? 22 : isShortLandscape ? 19 : 26);
    ctx.font = `600 ${isPortrait ? 11 : isShortLandscape ? 10 : 12.5}px system-ui, -apple-system, sans-serif`;
    const simLabel = "S I M U L A T O R";
    const simW = ctx.measureText(simLabel).width;
    ctx.fillStyle = "#fca5a5";
    ctx.fillText(simLabel, centerX, simY, w - 32);

    ctx.strokeStyle = "rgba(252, 165, 165, 0.55)";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(centerX - simW / 2 - 26, simY);
    ctx.lineTo(centerX - simW / 2 - 8, simY);
    ctx.moveTo(centerX + simW / 2 + 8, simY);
    ctx.lineTo(centerX + simW / 2 + 26, simY);
    ctx.stroke();

    ctx.fillStyle = "#e2e8f0";
    ctx.font = `500 ${isPortrait ? 11.5 : isShortLandscape ? 11 : 13}px system-ui, -apple-system, sans-serif`;
    ctx.fillText(
      "Simulasi Bus Antar Kota • Day & Night Cycle",
      centerX,
      simY + (isShortLandscape ? 17 : 22),
      w - 32
    );

    // Tombol cepat Orientasi Layar di Main Menu
    const orientBadgeW = 176;
    const orientBadgeH = 26;
    const orientBadgeY = simY + (isShortLandscape ? 32 : 40);
    const orientBadgeX = centerX - orientBadgeW / 2;
    registerMenuButton("hud_orient_toggle", orientBadgeX, orientBadgeY, orientBadgeW, orientBadgeH);
    const orientHovered = hoveredButtonId === "hud_orient_toggle";
    ctx.fillStyle = orientHovered ? "rgba(30, 41, 59, 0.90)" : "rgba(15, 23, 42, 0.72)";
    ctx.beginPath();
    ctx.roundRect(orientBadgeX, orientBadgeY, orientBadgeW, orientBadgeH, 13);
    ctx.fill();
    ctx.strokeStyle = orientHovered ? "#34d399" : "rgba(148, 163, 184, 0.36)";
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.fillStyle = "#f8fafc";
    ctx.font = "600 10.5px system-ui, -apple-system, sans-serif";
    const orientText =
      settings.orientationMode === "LANDSCAPE"
        ? "🔄 Orientasi: LANDSCAPE"
        : settings.orientationMode === "PORTRAIT"
          ? "🔄 Orientasi: PORTRAIT"
          : "🔄 Orientasi: OTOMATIS";
    ctx.fillText(orientText, centerX, orientBadgeY + orientBadgeH / 2);

    // 3 Tombol Utama: PLAY, LOAD SAVE GAME, PENGATURAN
    const btnW = Math.min(310, w - 48);
    const btnH = isShortLandscape ? 42 : 54;
    const btnGap = isShortLandscape ? 8 : 14;
    const startY = titleY + (isPortrait ? 106 : isShortLandscape ? 78 : 104);
    const btnX = centerX - btnW / 2;

    const saves = getAllSaves();
    const saveCount = Object.keys(saves).length;

    drawStyledMenuButton(
      "menu_play",
      btnX,
      startY,
      btnW,
      btnH + (isShortLandscape ? 2 : 4),
      "▶  PLAY",
      "Mulai perjalanan baru",
      "primary"
    );

    drawStyledMenuButton(
      "menu_load",
      btnX,
      startY + btnH + (isShortLandscape ? 2 : 4) + btnGap,
      btnW,
      btnH,
      "📂  LOAD SAVE GAME",
      saveCount > 0 ? `${saveCount} data tersimpan tersedia` : "Belum ada data tersimpan",
      "secondary"
    );

    drawStyledMenuButton(
      "menu_settings",
      btnX,
      startY + (btnH + btnGap) * 2 + (isShortLandscape ? 2 : 4),
      btnW,
      btnH,
      "⚙️  PENGATURAN",
      "Audio, waktu siang/malam, lalu lintas & cuaca",
      "secondary"
    );

    ctx.restore();
  }

  function drawPauseOverlay(w, h) {
    menuButtons = [];

    if (activeModal === "SETTINGS") {
      drawSettingsModal(w, h);
      return;
    }
    if (activeModal === "LOAD") {
      drawSaveLoadModal(w, h, "LOAD");
      return;
    }
    if (activeModal === "SAVE") {
      drawSaveLoadModal(w, h, "SAVE");
      return;
    }

    const {
      px,
      py,
      panelW,
      panelH,
      isCompact,
      contentTop,
    } = drawModalPanel(
      w,
      h,
      "⏸️ PERMAINAN DIJEDA",
      `Saldo: ${formatRupiah(money)}  •  Penumpang: ${passengers}/${MAX_PASSENGERS}`
    );

    const btnW = panelW - (isCompact ? 30 : 40);
    const bx = px + (isCompact ? 15 : 20);
    const bottomPad = isCompact ? 12 : 18;
    const availH = py + panelH - bottomPad - contentTop;
    const gap = isCompact ? 6 : 10;
    const btnH = Math.max(34, Math.floor((availH - gap * 4) / 5));
    let by = contentTop;

    drawStyledMenuButton("pause_resume", bx, by, btnW, btnH, "▶  LANJUTKAN", null, "primary");
    by += btnH + gap;

    drawStyledMenuButton("pause_save", bx, by, btnW, btnH, "💾  SIMPAN GAME", null, "secondary");
    by += btnH + gap;

    drawStyledMenuButton("pause_load", bx, by, btnW, btnH, "📂  LOAD SAVE GAME", null, "secondary");
    by += btnH + gap;

    drawStyledMenuButton("menu_settings", bx, by, btnW, btnH, "⚙️  PENGATURAN", null, "secondary");
    by += btnH + gap;

    drawStyledMenuButton("pause_main_menu", bx, by, btnW, btnH, "🏠  MAIN MENU", null, "danger");
  }

  // =========================================================================
  // 14. MAIN RENDER LOOP (REAL-TIME SKY, WEATHER RAIN/CLOUDS & LIGHTING)
  // =========================================================================
  function resize() {
    const vv = window.visualViewport;
    const rect = canvas.getBoundingClientRect();
    const rawW = vv ? vv.width : rect.width || window.innerWidth;
    const rawH = vv ? vv.height : rect.height || window.innerHeight;
    physW = Math.max(320, Math.round(rawW || 360));
    physH = Math.max(320, Math.round(rawH || 640));
    recomputeVirtualViewport();

    const dpr = Math.min(window.devicePixelRatio || 1, MAX_RENDER_DPR);
    canvas.width = Math.max(1, Math.floor(physW * dpr));
    canvas.height = Math.max(1, Math.floor(physH * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
  }
  window.addEventListener("resize", resize);
  window.addEventListener("orientationchange", () => {
    setTimeout(resize, 60);
  });
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", resize);
  }
  resize();
  applyScreenOrientationLock(settings.orientationMode);

  function drawCloud(x, y, scale, cloudDarkness, lighting = null) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);

    const dayFactor = lighting ? lighting.dayFactor : 0.7;
    const twilight = lighting ? lighting.twilight : 0.0;
    const nightAmt = 1.0 - dayFactor;

    let r = 250;
    let gCol = 252;
    let bCol = 255;

    r = r * (1 - nightAmt * 0.68) + 38 * (nightAmt * 0.68);
    gCol = gCol * (1 - nightAmt * 0.64) + 52 * (nightAmt * 0.64);
    bCol = bCol * (1 - nightAmt * 0.52) + 84 * (nightAmt * 0.52);

    if (twilight > 0.01) {
      r = Math.min(255, r + twilight * 28);
      gCol = Math.max(40, gCol - twilight * 32);
      bCol = Math.max(40, bCol - twilight * 58);
    }

    const darkFactor = Math.min(1, cloudDarkness * 0.75);
    r = Math.round(r * (1 - darkFactor * 0.45));
    gCol = Math.round(gCol * (1 - darkFactor * 0.45));
    bCol = Math.round(bCol * (1 - darkFactor * 0.42));

    const alpha = Math.max(0.45, Math.min(0.92, 0.55 + cloudDarkness * 0.25 + nightAmt * 0.12));
    ctx.fillStyle = `rgba(${r}, ${gCol}, ${bCol}, ${alpha})`;

    ctx.beginPath();
    ctx.roundRect(-34, -4, 98, 22, 11);
    ctx.arc(-14, -4, 15, 0, Math.PI * 2);
    ctx.arc(8, -10, 21, 0, Math.PI * 2);
    ctx.arc(34, -13, 24, 0, Math.PI * 2);
    ctx.arc(54, -5, 14, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawPlayerBusEntity(lampsOn) {
    ctx.save();
    ctx.translate(bus.x, bus.y);
    ctx.rotate(bus.angle);

    ctx.fillStyle = "rgba(15, 23, 42, 0.34)";
    ctx.beginPath();
    ctx.ellipse(2, 0, 118, 3.6, 0, 0, Math.PI * 2);
    ctx.fill();

    const idleVibY = !ss ? Math.sin(simTime * 48) * 0.35 : 0;

    ctx.save();
    ctx.globalAlpha = 1.0;
    ctx.translate(0, -12 + idleVibY);
    ctx.rotate(bus.pitch);
    ctx.translate(0, 12);
    drawVectorBus(ctx, !ss, remPressed, lampsOn, !N && !R_D && speed < -0.2);
    ctx.restore();

    const wheelSize = WHEEL_RADIUS * 2;
    ctx.save();
    ctx.translate(REAR_AXLE_X, -WHEEL_RADIUS);
    ctx.rotate(bus.rearAngle);
    ctx.drawImage(wheelSprite, -WHEEL_RADIUS, -WHEEL_RADIUS, wheelSize, wheelSize);
    ctx.restore();

    ctx.save();
    ctx.translate(FRONT_AXLE_X, -WHEEL_RADIUS);
    ctx.rotate(bus.frontAngle);
    ctx.drawImage(wheelSprite, -WHEEL_RADIUS, -WHEEL_RADIUS, wheelSize, wheelSize);
    ctx.restore();

    ctx.restore();
  }

  function drawParallaxLayer(tile, shiftX, horizonY, yOffset, viewW, alpha = 1.0) {
    if (alpha <= 0.001) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    const tileW = tile._logicalW || tile.width;
    const tileH = tile._logicalH || tile.height;
    const startIdx = Math.floor((shiftX - tileW) / tileW);
    const endIdx = Math.ceil((shiftX + viewW + tileW) / tileW);
    for (let i = startIdx; i <= endIdx; i++) {
      ctx.drawImage(tile, i * tileW - shiftX, horizonY - tileH + yOffset, tileW, tileH);
    }
    ctx.restore();
  }

  const SKY_PALETTES_DAY = [
    { top: [30, 64, 124], mid: [59, 130, 246], bot: [186, 230, 253] },
    { top: [30, 64, 124], mid: [14, 165, 233], bot: [224, 242, 254] },
    { top: [23, 37, 84], mid: [37, 99, 235], bot: [147, 197, 253] },
  ];

  const SKY_PALETTE_NIGHT = {
    top: [9, 17, 38],
    mid: [17, 31, 66],
    bot: [28, 49, 96],
  };

  const SKY_PALETTE_OVERCAST = {
    top: [51, 65, 85],
    mid: [71, 85, 105],
    bot: [100, 116, 139],
  };

  const FAR_TILES = [farMountainTile, farVillageTile, farCityTile];
  const NEAR_TILES = [nearHillTile, nearVillageTile, nearCityTile];

  function updateRainSplashes(dt, stepScale, camX, w) {
    if (weatherRainIntensity > 0.05 && rainSplashes.length < 56) {
      const spawnCount = Math.floor(weatherRainIntensity * 2.6 * stepScale + Math.random());
      for (let i = 0; i < spawnCount; i++) {
        const sx = camX - 40 + Math.random() * (w + 80);
        const roadOffsetY = -56 + Math.random() * 91;
        const sy = getTerrainY(sx) + roadOffsetY;

        rainSplashes.push({
          x: sx,
          y: sy,
          life: 0,
          maxLife: 0.24 + Math.random() * 0.14,
          maxRx: 2.8 + Math.random() * 2.2,
          maxRy: 1.0 + Math.random() * 0.7,
          bounceH: 2.5 + Math.random() * 2.5,
        });
      }
    }

    for (let i = rainSplashes.length - 1; i >= 0; i--) {
      const s = rainSplashes[i];
      s.life += dt;
      if (s.life >= s.maxLife) {
        rainSplashes[i] = rainSplashes[rainSplashes.length - 1];
        rainSplashes.pop();
      }
    }

    if (weatherRainIntensity > 0.2 && Math.abs(speed) > 8 && tireSplashes.length < 42) {
      const cosA = Math.cos(bus.angle);
      const sinA = Math.sin(bus.angle);
      const dirSign = speed >= 0 ? -1 : 1;
      const sprayProb = 1 - Math.pow(1 - Math.min(0.75, (Math.abs(speed) / 50) * weatherRainIntensity), stepScale);

      const axles = [REAR_AXLE_X, FRONT_AXLE_X];
      for (let a = 0; a < 2; a++) {
        if (Math.random() < sprayProb) {
          const axleX = axles[a];
          const wx = bus.x + axleX * cosA;
          const wy = bus.y + axleX * sinA;
          tireSplashes.push({
            x: wx + dirSign * (4 + Math.random() * 4),
            y: wy - 0.5,
            vx: dirSign * (0.8 + Math.random() * 1.4) + speed * WORLD_PX_PER_KMH * 0.35,
            vy: -0.45 - Math.random() * 0.85,
            r: 1.0 + Math.random() * 1.1,
            life: 0,
            maxLife: 0.28 + Math.random() * 0.14,
          });
        }
      }
    }

    for (let i = tireSplashes.length - 1; i >= 0; i--) {
      const t = tireSplashes[i];
      t.x += t.vx * stepScale;
      t.y += t.vy * stepScale;
      t.vy += 0.08 * stepScale;
      t.life += dt;
      if (t.life >= t.maxLife) {
        tireSplashes[i] = tireSplashes[tireSplashes.length - 1];
        tireSplashes.pop();
      }
    }
  }

  function drawRainSplashes() {
    if (rainSplashes.length === 0 && tireSplashes.length === 0) return;
    ctx.save();

    const baseAlpha = 0.28 + weatherRainIntensity * 0.32;
    ctx.lineWidth = 0.85;
    for (let pass = 0; pass < 2; pass++) {
      const passAlpha = pass === 0 ? baseAlpha * 0.85 : baseAlpha * 0.38;
      ctx.strokeStyle = `rgba(224, 242, 254, ${passAlpha.toFixed(2)})`;
      ctx.beginPath();
      for (let i = 0; i < rainSplashes.length; i++) {
        const s = rainSplashes[i];
        const prog = s.life / s.maxLife;
        if ((pass === 0 && prog >= 0.5) || (pass === 1 && prog < 0.5)) continue;
        const rx = 0.8 + s.maxRx * prog;
        const ry = 0.3 + s.maxRy * prog;
        ctx.moveTo(s.x + rx, s.y);
        ctx.ellipse(s.x, s.y, rx, ry, 0, 0, Math.PI * 2);
      }
      ctx.stroke();
    }

    ctx.fillStyle = `rgba(224, 242, 254, ${Math.min(0.85, baseAlpha * 0.95).toFixed(2)})`;
    for (let i = 0; i < rainSplashes.length; i++) {
      const s = rainSplashes[i];
      const prog = s.life / s.maxLife;
      if (prog < 0.65) {
        const arcY = Math.sin((prog / 0.65) * Math.PI) * s.bounceH;
        const spreadX = prog * 3.2;
        ctx.fillRect(s.x - spreadX, s.y - arcY, 1.1, 1.1);
        ctx.fillRect(s.x + spreadX, s.y - arcY * 0.85, 1.1, 1.1);
      }
    }

    if (tireSplashes.length > 0) {
      ctx.fillStyle = "rgba(224, 242, 254, 0.32)";
      ctx.beginPath();
      for (let i = 0; i < tireSplashes.length; i++) {
        const t = tireSplashes[i];
        ctx.moveTo(t.x + t.r, t.y);
        ctx.arc(t.x, t.y, t.r, 0, Math.PI * 2);
      }
      ctx.fill();
    }

    ctx.restore();
  }

  function drawRainOverlay(w, h, stepScale = 1.0) {
    if (weatherRainIntensity <= 0.02) return;
    ctx.save();
    ctx.strokeStyle = `rgba(186, 230, 253, ${(0.22 + weatherRainIntensity * 0.34).toFixed(2)})`;
    ctx.lineWidth = 0.85;
    ctx.lineCap = "round";

    const windShift = -2.6 - Math.min(18, Math.abs(speed) * 0.075);
    const activeDrops = Math.floor(rainDrops.length * Math.min(1, weatherRainIntensity / 0.62));

    ctx.beginPath();
    for (let i = 0; i < activeDrops; i++) {
      const d = rainDrops[i];
      d.x += windShift * stepScale;
      d.y += d.speed * stepScale;
      if (d.x < -40) d.x += w + 80;
      if (d.x > w + 40) d.x -= w + 80;
      if (d.y > h + 20) {
        d.y = -20;
        d.x = Math.random() * w;
      }
      ctx.moveTo(d.x, d.y);
      ctx.lineTo(d.x + windShift * 0.45, d.y + d.len);
    }
    ctx.stroke();
    ctx.restore();
  }

  function render(timestamp) {
    if (lastFrameTime === null) lastFrameTime = timestamp || performance.now();
    const nowTs = timestamp || performance.now();
    const rawDt = (nowTs - lastFrameTime) / 1000;
    lastFrameTime = nowTs;
    const dt = Math.max(0.001, Math.min(0.05, Number.isFinite(rawDt) ? rawDt : 1 / 60));
    const stepScale = dt * 60;

    recomputeVirtualViewport();
    stepSimulation(dt, stepScale);

    const dpr = Math.min(window.devicePixelRatio || 1, MAX_RENDER_DPR);
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (virtualRot === 1) {
      ctx.translate(physW, 0);
      ctx.rotate(Math.PI / 2);
    } else if (virtualRot === -1) {
      ctx.translate(0, physH);
      ctx.rotate(-Math.PI / 2);
    }

    const w = viewW;
    const h = viewH;
    const isPortrait = getEffectivePortrait(w, h);
    const zoneBlend = getZoneBlend(bus.x);
    const lighting = getLightingState();

    // 1. Realistic Smooth Sky Gradient
    const skyA = SKY_PALETTES_DAY[zoneBlend.zoneA];
    const skyB = SKY_PALETTES_DAY[zoneBlend.zoneB];
    const parseRgb = (str) => str.match(/\d+/g).map(Number);

    let dayTop = parseRgb(lerpRgb(skyA.top, skyB.top, zoneBlend.t));
    let dayMid = parseRgb(lerpRgb(skyA.mid, skyB.mid, zoneBlend.t));
    let dayBot = parseRgb(lerpRgb(skyA.bot, skyB.bot, zoneBlend.t));

    if (weatherCloudiness > 0.01) {
      dayTop = parseRgb(lerpRgb(dayTop, SKY_PALETTE_OVERCAST.top, weatherCloudiness * 0.85));
      dayMid = parseRgb(lerpRgb(dayMid, SKY_PALETTE_OVERCAST.mid, weatherCloudiness * 0.85));
      dayBot = parseRgb(lerpRgb(dayBot, SKY_PALETTE_OVERCAST.bot, weatherCloudiness * 0.85));
    }

    const nightAmt = 1.0 - lighting.dayFactor;
    const finalTop = lerpRgb(dayTop, SKY_PALETTE_NIGHT.top, nightAmt);
    const finalMid = lerpRgb(dayMid, SKY_PALETTE_NIGHT.mid, nightAmt);
    const finalBot = lerpRgb(dayBot, SKY_PALETTE_NIGHT.bot, nightAmt);

    const skyKey = `${Math.round(h)}|${finalTop}|${finalMid}|${finalBot}`;
    if (!render._skyCache || render._skyCache.key !== skyKey) {
      const grad = ctx.createLinearGradient(0, 0, 0, h * 0.78);
      grad.addColorStop(0, finalTop);
      grad.addColorStop(0.55, finalMid);
      grad.addColorStop(1, finalBot);
      render._skyCache = { key: skyKey, grad };
    }
    ctx.fillStyle = render._skyCache.grad;
    ctx.fillRect(0, 0, w, h);

    if (lighting.twilight > 0.02) {
      const twGrad = ctx.createLinearGradient(0, h * 0.2, 0, h * 0.72);
      twGrad.addColorStop(0, "rgba(249, 115, 22, 0)");
      twGrad.addColorStop(0.6, `rgba(251, 146, 60, ${lighting.twilight * 0.28})`);
      twGrad.addColorStop(1, `rgba(253, 186, 116, ${lighting.twilight * 0.38})`);
      ctx.fillStyle = twGrad;
      ctx.fillRect(0, 0, w, h * 0.72);
    }

    if (lighting.dayFactor < 0.42 && weatherCloudiness < 0.72) {
      const baseStarAlpha = Math.min(0.95, ((0.42 - lighting.dayFactor) / 0.36) * 0.92 * (1 - weatherCloudiness * 0.75));
      for (let s = 0; s < 64; s++) {
        const rawX = (hashSeed(s * 13 + 1) * w - (bus.x * 0.008) % w + w) % w;
        const sy = hashSeed(s * 13 + 2) * (h * 0.40);
        const sr = 0.95 + (s % 4) * 0.45;
        const twinkle = 0.65 + 0.35 * Math.sin(simTime * (1.6 + (s % 5) * 0.45) + s * 1.3);
        const sAlpha = Math.max(0.08, Math.min(1.0, baseStarAlpha * twinkle));

        ctx.fillStyle = `rgba(248, 250, 252, ${sAlpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(rawX, sy, sr, 0, Math.PI * 2);
        ctx.fill();

        if (s % 7 === 0 && sAlpha > 0.45) {
          ctx.fillStyle = `rgba(224, 242, 254, ${(sAlpha * 0.25).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(rawX, sy, sr * 2.4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    if (dayPhase >= 0.22 && dayPhase <= 0.78 && weatherCloudiness < 0.85) {
      const sunProg = Math.max(0, Math.min(1, (dayPhase - 0.22) / 0.56));
      const sunX = w * (0.14 + sunProg * 0.72);
      const sunArc = Math.sin(sunProg * Math.PI);
      const sunY = (isPortrait ? h * 0.28 : h * 0.34) - sunArc * (isPortrait ? h * 0.16 : h * 0.20);
      const sunAlpha = Math.min(1, lighting.dayFactor * 1.3) * (1 - weatherCloudiness * 0.8);

      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, sunAlpha));
      drawCachedGlow(ctx, sunX, sunY, 125, 125, "sun_halo", [
        [0, "rgba(255, 251, 235, 0.95)"],
        [0.22, "rgba(254, 240, 138, 0.42)"],
        [0.6, "rgba(253, 224, 71, 0.12)"],
        [1, "rgba(253, 224, 71, 0)"],
      ]);
      ctx.restore();
    } else if (lighting.dayFactor <= 0.32 && weatherCloudiness < 0.80) {
      const nightProg = dayPhase > 0.75 ? (dayPhase - 0.75) / 0.5 : (dayPhase + 0.25) / 0.5;
      const moonX = w * (0.18 + Math.max(0, Math.min(1, nightProg)) * 0.64);
      const moonArc = Math.sin(Math.max(0, Math.min(1, nightProg)) * Math.PI);
      const moonY = (isPortrait ? h * 0.22 : h * 0.25) - moonArc * (isPortrait ? h * 0.11 : h * 0.14);
      const moonAlpha = Math.min(1, ((0.32 - lighting.dayFactor) / 0.22) * 1.15) * (1 - weatherCloudiness * 0.75);

      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, moonAlpha));
      drawCachedGlow(ctx, moonX, moonY, 130, 130, "moon_glow", [
        [0, "rgba(255, 255, 255, 0.95)"],
        [0.18, "rgba(224, 242, 254, 0.58)"],
        [0.50, "rgba(147, 197, 253, 0.22)"],
        [1, "rgba(147, 197, 253, 0)"],
      ]);

      // Piringan bulan terang di pusat cahaya
      ctx.fillStyle = `rgba(255, 255, 255, ${Math.min(1, moonAlpha * 1.1)})`;
      ctx.beginPath();
      ctx.arc(moonX, moonY, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    const cloudCount = weatherCloudiness > 0.3 ? 6 : 2;
    const baseCloudY = isPortrait ? h * 0.15 : h * 0.18;
    for (let c = 0; c < cloudCount; c++) {
      const speedMult = 8 + c * 2.5;
      const offsetFrac = (c * 0.27) % 1.0;
      const cloudDrift = (((simTime * speedMult + bus.x * 0.04) % (w + 280)) + (w + 280)) % (w + 280);
      const cx = ((w * offsetFrac - cloudDrift) + w + 280) % (w + 280) - 120;
      const cy = baseCloudY + (c % 3) * 24;
      drawCloud(cx, cy, 0.85 + (c % 3) * 0.28, weatherCloudiness, lighting);
    }

    const worldViewW = w / CAMERA_ZOOM;
    const worldViewH = h / CAMERA_ZOOM;
    const camX = bus.x - worldViewW * (isPortrait ? 0.44 : 0.38);
    const camY = bus.y - worldViewH * (isPortrait ? 0.58 : 0.55);

    // 2. Multi-Biome Parallax Background (Zoom-out 35% untuk cakupan pemandangan lebih luas)
    ctx.save();
    ctx.scale(CAMERA_ZOOM, CAMERA_ZOOM);

    const horizonY = bus.y - camY + 48;
    const farShift = camX * 0.18;
    const nearShift = camX * 0.42;

    const alphaA = zoneBlend.t > 0.001 ? 1.0 - zoneBlend.t * 0.45 : 1.0;
    const alphaB = zoneBlend.t > 0.001 ? smoothstep(zoneBlend.t) : 0.0;

    drawParallaxLayer(FAR_TILES[zoneBlend.zoneA], farShift, horizonY, 30, worldViewW, alphaA);
    if (alphaB > 0.001) {
      drawParallaxLayer(FAR_TILES[zoneBlend.zoneB], farShift, horizonY, 30, worldViewW, alphaB);
    }

    drawParallaxLayer(NEAR_TILES[zoneBlend.zoneA], nearShift, horizonY, 24, worldViewW, alphaA);
    if (alphaB > 0.001) {
      drawParallaxLayer(NEAR_TILES[zoneBlend.zoneB], nearShift, horizonY, 24, worldViewW, alphaB);
    }

    // 3. World Space (Zoom-out 35%)
    ctx.save();
    ctx.translate(-camX, -camY);

    drawUnlimitedRoad(camX, worldViewW, worldViewH, lighting.lampsOn);
    drawRainSplashes();

    particles.forEach((p) => {
      const alpha = (1 - p.life / p.maxLife) * p.alpha;
      ctx.fillStyle = `rgba(226, 232, 240, ${Math.max(0, alpha)})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    });

    const renderQueue = [{ sortY: bus.y, draw: () => drawPlayerBusEntity(lighting.lampsOn) }];
    for (const car of npcCars) {
      if (car.x > camX - 280 && car.x < camX + worldViewW + 280) {
        renderQueue.push({
          sortY: car.y,
          draw: () => drawNpcVehicle(ctx, car, lighting.lampsOn),
        });
      }
    }
    renderQueue.sort((a, b) => a.sortY - b.sortY);
    for (const item of renderQueue) {
      item.draw();
    }

    ctx.restore(); // End world translate
    ctx.restore(); // End CAMERA_ZOOM scale

    // 4. Realistic Atmospheric Night Shading (single-pass fill tanpa alokasi gradient tiap frame)
    if (lighting.darkness > 0.015) {
      ctx.fillStyle = `rgba(9, 17, 38, ${(lighting.darkness * 0.71).toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);
    }

    // 4B. Smooth Neon Streetlight, Architectural Sign, SPBU & Bus Stop Illumination (Zoom-aligned)
    if (lighting.lampsOn && lighting.neonIntensity > 0.02) {
      ctx.save();
      ctx.scale(CAMERA_ZOOM, CAMERA_ZOOM);
      ctx.translate(-camX, -camY);
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = Math.min(0.88, 0.42 + lighting.neonIntensity * 0.46);

      const slFirst = Math.floor((camX - 240) / STREETLIGHT_SPACING);
      const slLast = Math.ceil((camX + worldViewW + 240) / STREETLIGHT_SPACING);

      // 1. Efek Cahaya Neon Smooth pada Tiang Lampu Jalan (PJU) — berbasis cached sprite tanpa blur berat
      for (let slot = slFirst; slot <= slLast; slot++) {
        const info = getStreetlightWorldInfo(slot);
        if (!info) continue;

        const lx = info.lampX;
        const ly = info.lampY;
        const pal = info.palette;

        drawCachedGlow(ctx, lx, ly + 8, 72, 72, `pju_${pal.tubeEdge}`, [
          [0, pal.glowInner],
          [0.22, pal.glowMid],
          [0.55, pal.beamMid],
          [1, pal.glowOuter],
        ]);

        drawNeonTubeFast(ctx, lx - 6.5, ly, lx + 6.5, ly, pal.tubeCore, pal.glowMid, 2.8);
      }

      // 2. Efek Neon Smooth Papan Bangunan Perkotaan
      const propSpacing = 320;
      const firstSlot = Math.floor((camX - 300) / propSpacing);
      const lastSlot = Math.ceil((camX + worldViewW + 300) / propSpacing);
      const neonPalette = [
        { core: "rgba(224, 242, 254, 0.92)", glow: "rgba(56, 189, 248, 0.42)", mid: "rgba(56, 189, 248, 0.34)", soft: "rgba(56, 189, 248, 0.12)", outer: "rgba(14, 165, 233, 0)" },
        { core: "rgba(255, 228, 230, 0.92)", glow: "rgba(251, 113, 133, 0.40)", mid: "rgba(251, 113, 133, 0.32)", soft: "rgba(251, 113, 133, 0.11)", outer: "rgba(244, 63, 94, 0)" },
        { core: "rgba(209, 250, 229, 0.92)", glow: "rgba(52, 211, 153, 0.40)", mid: "rgba(52, 211, 153, 0.32)", soft: "rgba(52, 211, 153, 0.11)", outer: "rgba(16, 185, 129, 0)" },
        { core: "rgba(254, 249, 195, 0.92)", glow: "rgba(250, 204, 21, 0.40)", mid: "rgba(250, 204, 21, 0.32)", soft: "rgba(250, 204, 21, 0.11)", outer: "rgba(234, 179, 8, 0)" },
      ];

      for (let slot = firstSlot; slot <= lastSlot; slot++) {
        const px = slot * propSpacing + 90;
        if (isNearAnyBusStop(px, 240)) continue;
        const { zoneA, zoneB, t } = getZoneBlend(px);
        const rMix = hashSeed(slot * 7 + 9);
        const zone = rMix < t ? zoneB : zoneA;
        const r1 = hashSeed(slot * 3 + 1);
        const r2 = hashSeed(slot * 3 + 2);

        if (zone === 2 && r1 < 0.72) {
          const edgeFadeX = Math.min(1, Math.max(0, Math.min((px - (camX - 180)) / 90, ((camX + worldViewW + 180) - px) / 90)));
          const zoneFade = zoneB === 2 && zoneA !== 2 ? smoothstep(t) : zoneA === 2 && zoneB !== 2 ? 1.0 - smoothstep(t) : 1.0;
          const signFade = edgeFadeX * zoneFade;
          if (signFade <= 0.02) continue;

          const rh = r2 > 0.5 ? 74 : 56;
          const roadInfo = getRoadAtX(px, -74);
          const signIdx = Math.abs(slot) % neonPalette.length;
          const nTheme = neonPalette[signIdx];
          const signLocalY = -(rh + 4);

          ctx.save();
          ctx.globalAlpha *= signFade;
          ctx.translate(px, roadInfo.y);
          ctx.rotate(roadInfo.angle * 0.35);

          drawCachedGlow(ctx, 0, signLocalY, 54, 16, `sign_${signIdx}`, [
            [0, nTheme.mid],
            [0.5, nTheme.soft],
            [1, nTheme.outer],
          ]);

          ctx.strokeStyle = nTheme.glow;
          ctx.lineWidth = 5.5;
          ctx.beginPath();
          ctx.roundRect(-36, signLocalY - 3, 72, 6, 3);
          ctx.stroke();

          ctx.strokeStyle = nTheme.core;
          ctx.lineWidth = 2.0;
          ctx.beginPath();
          ctx.roundRect(-36, signLocalY - 3, 72, 6, 3);
          ctx.stroke();

          ctx.restore();
        }
      }

      // 3. Efek Neon Smooth Kanopi SPBU
      const spbuFirstSlot = Math.max(0, Math.floor((camX - 360 - FIRST_SPBU_X) / SPBU_INTERVAL));
      const spbuLastSlot = Math.ceil((camX + worldViewW + 360 - FIRST_SPBU_X) / SPBU_INTERVAL);
      for (let slot = spbuFirstSlot; slot <= spbuLastSlot; slot++) {
        const spbu = getGasStationAtSlot(slot);
        if (!spbu) continue;
        const gRoad = getRoadAtX(spbu.x, -72);

        ctx.save();
        ctx.translate(spbu.x, gRoad.y);
        ctx.rotate(gRoad.angle * 0.35);

        drawCachedGlow(ctx, 0, -56, 105, 105, "spbu_glow", [
          [0, "rgba(255, 255, 255, 0.36)"],
          [0.45, "rgba(186, 230, 253, 0.14)"],
          [1, "rgba(186, 230, 253, 0)"],
        ]);

        drawNeonTubeFast(ctx, -76, -58, 76, -58, "rgba(240, 249, 255, 0.94)", "rgba(56, 189, 248, 0.42)", 2.3);

        ctx.restore();
      }

      // 4. Efek Neon Smooth Kanopi Halte Bus
      for (let i = 0; i < busStops.length; i++) {
        const stop = busStops[i];
        if (stop.x < camX - 320 || stop.x > camX + worldViewW + 320) continue;
        const sRoad = getRoadAtX(stop.x, -72);

        ctx.save();
        ctx.translate(stop.x, sRoad.y);
        ctx.rotate(sRoad.angle);

        drawCachedGlow(ctx, 0, -40, 74, 74, "stop_glow", [
          [0, "rgba(125, 211, 252, 0.28)"],
          [0.5, "rgba(56, 189, 248, 0.09)"],
          [1, "rgba(56, 189, 248, 0)"],
        ]);

        drawNeonTubeFast(ctx, -54, -40, 54, -40, "rgba(224, 242, 254, 0.92)", "rgba(56, 189, 248, 0.38)", 2.0);

        ctx.restore();
      }

      ctx.restore();
    }

    if (lightningFlash > 0.01) {
      ctx.save();
      ctx.fillStyle = `rgba(255, 255, 255, ${lightningFlash * 0.35})`;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }

    // 5. Weather Rain Particles
    drawRainOverlay(w, h, gameState === "PLAYING" && activeModal === null ? stepScale : 0);

    // 6. UI Layer berdasarkan gameState
    if (gameState === "MENU") {
      drawMainMenuOverlay(w, h, lighting);
      ctx.restore();
      requestAnimationFrame(render);
      return;
    }

    // Gameplay HUD
    menuButtons = [];
    const hud = computeHudLayout(w, h);
    hitboxes = hud;
    drawTopInfoHud(w, lighting, hud);

    drawVectorPedal(hud.rem, "REM", remPressed, "#f87171");
    drawVectorPedal(hud.kopling, "KOPLING", koplingPressed, "#38bdf8");
    drawVectorPedal(hud.gas, "GAS", gasPressed, "#10b981");

    drawVectorButton(
      hud.horn,
      horn,
      horn ? "rgba(120, 53, 15, 0.88)" : "rgba(15, 23, 42, 0.66)",
      horn ? "#fbbf24" : "rgba(148, 163, 184, 0.36)",
      (g, bw, bh) => {
        g.fillStyle = horn ? "#fde047" : "#f8fafc";
        const cx = bw / 2, cy = bh / 2;
        g.beginPath();
        g.moveTo(cx - 9, cy - 3.5);
        g.lineTo(cx - 2, cy - 3.5);
        g.lineTo(cx + 8, cy - 9.5);
        g.lineTo(cx + 8, cy + 9.5);
        g.lineTo(cx - 2, cy + 3.5);
        g.lineTo(cx - 9, cy + 3.5);
        g.closePath();
        g.fill();
      }
    );

    drawPhysicsGearbox(hud.shifter);
    drawVectorSpeedometer(hud.spm);

    drawVectorButton(
      hud.door,
      doorOpen,
      doorOpen ? "rgba(6, 78, 59, 0.88)" : "rgba(15, 23, 42, 0.66)",
      doorOpen ? "#34d399" : "rgba(148, 163, 184, 0.36)",
      (g, bw, bh) => {
        const cx = bw / 2;
        const cy = bh / 2 - 3;
        const strokeCol = doorOpen ? "#6ee7b7" : "#f8fafc";

        g.strokeStyle = strokeCol;
        g.lineWidth = 1.6;
        g.beginPath();
        g.roundRect(cx - 8, cy - 8, 16, 15, 2.5);
        g.stroke();

        const gapOpen = doorOpen ? 4.5 : 0.8;
        g.fillStyle = doorOpen ? "#34d399" : "#94a3b8";
        g.fillRect(cx - 6.5, cy - 6.5, 6 - gapOpen * 0.6, 12);
        g.fillRect(cx + 0.5 + gapOpen * 0.6, cy - 6.5, 6 - gapOpen * 0.6, 12);

        g.fillStyle = doorOpen ? "#6ee7b7" : "#f8fafc";
        g.font = "600 6.5px system-ui, -apple-system, sans-serif";
        g.textAlign = "center";
        g.textBaseline = "bottom";
        g.fillText("PINTU", cx, bh - 2.5);
      }
    );

    const engineRunning = !ss;
    drawVectorButton(
      hud.ss,
      engineRunning,
      engineRunning ? "rgba(6, 78, 59, 0.88)" : "rgba(15, 23, 42, 0.66)",
      engineRunning ? "#34d399" : "rgba(148, 163, 184, 0.36)",
      (g, bw, bh) => {
        const cx = bw / 2, cy = bh / 2, r = 8;
        g.strokeStyle = engineRunning ? "#34d399" : "#f8fafc";
        g.lineWidth = 2.0;
        g.lineCap = "round";
        g.beginPath();
        g.arc(cx, cy, r, -Math.PI * 0.32, Math.PI * 1.32, false);
        g.stroke();

        g.beginPath();
        g.moveTo(cx, cy - r - 2);
        g.lineTo(cx, cy - 1);
        g.stroke();
      }
    );

    if (gameState === "PAUSED" || activeModal !== null) {
      drawPauseOverlay(w, h);
    }

    ctx.restore();
    requestAnimationFrame(render);
  }

  requestAnimationFrame(render);
})();
