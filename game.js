(() => {
  const canvas = document.getElementById("gameCanvas");
  const ctx = canvas.getContext("2d");

  let viewW = window.innerWidth;
  let viewH = window.innerHeight;

  function getPointerPos(e) {
    const rect = canvas.getBoundingClientRect();
    const rawX = e.clientX - rect.left;
    const rawY = e.clientY - rect.top;
    if (isVirtualRotated) {
      return {
        x: Math.max(0, rect.height - rawY),
        y: rawX,
      };
    }
    return {
      x: rawX,
      y: rawY,
    };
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

  const MAX_SPEED_KMH = 70.0;
  const MAX_REV_SPEED_KMH = 25.0;
  const SPEEDO_DISPLAY_MAX = 250.0;
  const WORLD_PX_PER_KMH = 0.115;
  const PX_PER_KM = 2500;

  let speed = 0.0;       // range -25 .. 70 (KM/H)
  let R_D = false;       // false = R (reverse), true = D (drive)
  let N = true;          // true = Neutral
  let n = 0.0;           // neutral rev counter (0 .. 2)
  let jarum = 0.0;       // speedometer needle value (0 .. 250)
  let ss = true;         // true = engine OFF, false = engine ON
  let horn = false;      // horn active state
  let doorOpen = false;  // false = pintu tertutup, true = pintu terbuka
  let doorProgress = 0.0; // 0.0 (tertutup) .. 1.0 (terbuka penuh)
  let doorHintCooldown = 0.0;

  // Physics-based Gearbox Shifter State (Slot 0 = D, Slot 1 = N, Slot 2 = R)
  let shifterTargetSlot = 1;
  let shifterPos = 1.0;
  let shifterVel = 0.0;
  let shifterDragging = false;
  let shifterPointerId = null;
  let shifterDragStartY = 0;
  let shifterDragStartPos = 1.0;
  let shifterMoved = false;

  let gasPressed = false;
  let remPressed = false;
  let hornTimer = null;
  let startTimer = null;
  let simTime = 0;
  let lastFrameTime = null;

  // Settings (Persisted in localStorage)
  const settings = {
    bgmEnabled: false,
    sfxEnabled: true,
    trafficDensity: "NORMAL", // "SEPI" (3) | "NORMAL" (5) | "RAMAI" (8)
    weatherMode: "AUTO",      // "AUTO" | "CLEAR" | "RAIN"
    timeMode: "REALTIME",     // "REALTIME" | "MORNING" | "AFTERNOON" | "EVENING" | "NIGHT"
    orientationMode: "AUTO",  // "AUTO" | "LANDSCAPE" | "PORTRAIT"
  };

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

  let nativeOrientationLocked = false;
  let isVirtualRotated = false;

  function requestNativeAppOrientation(mode) {
    // 1. Bridge native wrapper / Android WebView / Capacitor / Cordova jika tersedia
    try {
      if (window.Android && typeof window.Android.setOrientation === "function") {
        window.Android.setOrientation(mode);
        return true;
      }
      if (window.NativeBridge && typeof window.NativeBridge.setScreenOrientation === "function") {
        window.NativeBridge.setScreenOrientation(mode);
        return true;
      }
      if (
        window.Capacitor &&
        window.Capacitor.Plugins &&
        window.Capacitor.Plugins.ScreenOrientation
      ) {
        if (mode === "AUTO") {
          window.Capacitor.Plugins.ScreenOrientation.unlock();
        } else {
          window.Capacitor.Plugins.ScreenOrientation.lock({
            orientation: mode === "LANDSCAPE" ? "landscape" : "portrait",
          });
        }
        return true;
      }
    } catch (_) {}
    return false;
  }

  async function applyOrientationSetting(userTriggered = false) {
    const mode = settings.orientationMode;
    nativeOrientationLocked = false;

    // Nonaktifkan fallback rotasi virtual agar tidak hanya memutar tampilan canvas game
    isVirtualRotated = false;
    document.documentElement.dataset.appOrientation = mode.toLowerCase();

    // Sinkronkan juga meta screen-orientation untuk mode aplikasi terpasang (PWA / WebView)
    let orientationMeta = document.querySelector('meta[name="screen-orientation"]');
    if (!orientationMeta) {
      orientationMeta = document.createElement("meta");
      orientationMeta.name = "screen-orientation";
      document.head.appendChild(orientationMeta);
    }
    orientationMeta.content =
      mode === "AUTO" ? "any" : mode === "LANDSCAPE" ? "landscape" : "portrait";

    const handledByWrapper = requestNativeAppOrientation(mode);
    if (handledByWrapper) {
      nativeOrientationLocked = mode !== "AUTO";
    }

    try {
      if (mode === "AUTO") {
        if (screen.orientation && typeof screen.orientation.unlock === "function") {
          screen.orientation.unlock();
        } else if (typeof screen.unlockOrientation === "function") {
          screen.unlockOrientation();
        }
      } else {
        const targetLock = mode === "LANDSCAPE" ? "landscape" : "portrait";
        if (screen.orientation && typeof screen.orientation.lock === "function") {
          // Banyak browser/WebView mewajibkan fullscreen terlebih dahulu sebelum mengunci orientasi aplikasi
          if (
            userTriggered &&
            !document.fullscreenElement &&
            document.documentElement &&
            typeof document.documentElement.requestFullscreen === "function"
          ) {
            await document.documentElement.requestFullscreen().catch(() => {});
          }
          await screen.orientation.lock(targetLock);
          nativeOrientationLocked = true;
        } else if (typeof screen.lockOrientation === "function") {
          nativeOrientationLocked = !!screen.lockOrientation(targetLock);
        }
      }
    } catch (_) {
      nativeOrientationLocked = handledByWrapper && mode !== "AUTO";
    }

    if (typeof resize === "function") {
      resize();
    }

    if (userTriggered) {
      const label =
        mode === "AUTO" ? "Otomatis" : mode === "LANDSCAPE" ? "Landscape" : "Portrait";
      if (mode !== "AUTO" && !nativeOrientationLocked) {
        showToast(
          `Orientasi Aplikasi: ${label} (aktifkan layar penuh / rotasi sistem jika belum terkunci)`,
          2.6,
          "rgba(2, 132, 199, 0.90)"
        );
      } else {
        showToast(`Orientasi Aplikasi: ${label}`, 2.0, "rgba(2, 132, 199, 0.90)");
      }
    }
  }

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

  let weatherState = "CLEAR"; // "CLEAR" | "CLOUDY" | "RAIN"
  let weatherCloudiness = 0.0;
  let weatherRainIntensity = 0.0;
  let lightningFlash = 0.0;
  let nextLightningTimer = 7.0;

  const rainDrops = [];
  for (let i = 0; i < 160; i++) {
    rainDrops.push({
      x: Math.random() * 1600,
      y: Math.random() * 900,
      len: 14 + Math.random() * 14,
      speed: 14 + Math.random() * 8,
    });
  }

  function updateWeatherAndTime(dt, stepScale = 1.0) {
    // 1. Update Real-Time Day/Night Phase
    dayPhase = getEffectiveDayPhase();

    // 2. Update Weather
    let targetCloud = 0.0;
    let targetRain = 0.0;

    if (settings.weatherMode === "CLEAR") {
      weatherState = "CLEAR";
      targetCloud = 0.0;
      targetRain = 0.0;
    } else if (settings.weatherMode === "RAIN") {
      weatherState = "RAIN";
      targetCloud = 1.0;
      targetRain = 1.0;
    } else {
      const wCycle = simTime % WEATHER_TOTAL_DUR;
      if (wCycle < WEATHER_CLEAR_DUR) {
        weatherState = "CLEAR";
        if (wCycle < 4.0) {
          const k = 1.0 - wCycle / 4.0;
          targetCloud = k * 0.6;
          targetRain = k * 0.5;
        } else if (wCycle > WEATHER_CLEAR_DUR - 5.0) {
          targetCloud = ((wCycle - (WEATHER_CLEAR_DUR - 5.0)) / 5.0) * 0.65;
        }
      } else if (wCycle < WEATHER_CLEAR_DUR + WEATHER_CLOUDY_DUR) {
        weatherState = "CLOUDY";
        const cTime = wCycle - WEATHER_CLEAR_DUR;
        targetCloud = 0.65 + Math.min(0.35, (cTime / WEATHER_CLOUDY_DUR) * 0.35);
        if (cTime > WEATHER_CLOUDY_DUR - 3.0) {
          targetRain = ((cTime - (WEATHER_CLOUDY_DUR - 3.0)) / 3.0) * 0.4;
        }
      } else {
        weatherState = "RAIN";
        const rTime = wCycle - (WEATHER_CLEAR_DUR + WEATHER_CLOUDY_DUR);
        targetCloud = 1.0;
        if (rTime < 2.5) {
          targetRain = 0.4 + (rTime / 2.5) * 0.6;
        } else if (rTime > WEATHER_RAIN_DUR - 3.0) {
          targetRain = Math.max(0, (WEATHER_RAIN_DUR - rTime) / 3.0);
        } else {
          targetRain = 1.0;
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
    if (weatherRainIntensity > 0.65) {
      nextLightningTimer -= dt;
      if (nextLightningTimer <= 0) {
        lightningFlash = 0.65;
        nextLightningTimer = 6.0 + Math.random() * 9.0;
        sfx.playThunder();
      }
    }
  }

  function getLightingState() {
    // dayPhase: 0.00 = 00:00, 0.25 = 06:00, 0.50 = 12:00, 0.75 = 18:00
    const rawSun = Math.sin((dayPhase - 0.25) * Math.PI * 2);
    const dayFactor = Math.max(0, Math.min(1, (rawSun + 0.22) / 1.12));
    const twilight = Math.max(0, 1.0 - Math.abs(rawSun) * 3.2) * (1.0 - weatherCloudiness * 0.55);

    const effectiveLight = dayFactor * (1.0 - weatherCloudiness * 0.26);
    // Kegelapan malam dibatasi agar jalan, bus & lingkungan tetap terang dan jelas
    const darkness = Math.max(0, Math.min(0.35, (1.0 - effectiveLight) * 0.37));
    const lampsOn = effectiveLight < 0.56 || weatherRainIntensity > 0.28;
    const neonIntensity = lampsOn
      ? Math.max(0.60, Math.min(1.0, (1.0 - effectiveLight) * 1.15 + weatherRainIntensity * 0.35))
      : 0.30;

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

    playGearShiftClick(vol = 0.24) {
      if (!settings.sfxEnabled) return;
      this.ensureContext();
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(240, now);
      osc.frequency.exponentialRampToValueAtTime(95, now + 0.045);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(vol, now + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.05);
      osc.connect(gain).connect(this.getOut());
      osc.start(now);
      osc.stop(now + 0.055);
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
        return;
      }
      if (!this.idleOsc) {
        const osc = this.ctx.createOscillator();
        const subOsc = this.ctx.createOscillator();
        const filter = this.ctx.createBiquadFilter();
        const gain = this.ctx.createGain();

        osc.type = "sawtooth";
        osc.frequency.value = 50;
        subOsc.type = "triangle";
        subOsc.frequency.value = 25;

        filter.type = "lowpass";
        filter.frequency.value = 240;
        gain.gain.value = 0.0001;

        osc.connect(filter);
        subOsc.connect(filter);
        filter.connect(gain).connect(this.getOut());

        osc.start();
        subOsc.start();
        this.idleOsc = osc;
        this.idleSubOsc = subOsc;
        this.idleGain = gain;
      }
      const loadFactor = Math.min(
        1,
        Math.abs(speed) / MAX_SPEED_KMH + (N ? n * 0.40 : 0) + (gasPressed ? 0.28 : 0)
      );
      const targetFreq = 46 + loadFactor * 74;
      const targetVol = 0.35 + loadFactor * 0.50;
      this.idleOsc.frequency.setTargetAtTime(targetFreq, this.ctx.currentTime, 0.05);
      if (this.idleSubOsc) {
        this.idleSubOsc.frequency.setTargetAtTime(targetFreq * 0.5, this.ctx.currentTime, 0.05);
      }
      this.idleGain.gain.setTargetAtTime(targetVol, this.ctx.currentTime, 0.05);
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
  function createOffscreen(w, h, drawFn) {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    drawFn(c.getContext("2d"), w, h);
    return c;
  }

  // --- ZONE 1: PEGUNUNGAN & HUTAN ---
  const farMountainTile = createOffscreen(1200, 260, (g, w, h) => {
    g.fillStyle = "#334155";
    g.beginPath();
    g.moveTo(0, h);
    g.lineTo(0, h * 0.58);
    g.lineTo(140, h * 0.22);
    g.lineTo(290, h * 0.52);
    g.lineTo(480, h * 0.14);
    g.lineTo(680, h * 0.48);
    g.lineTo(860, h * 0.20);
    g.lineTo(1040, h * 0.50);
    g.lineTo(1200, h * 0.58);
    g.lineTo(1200, h);
    g.closePath();
    g.fill();

    g.fillStyle = "rgba(148, 163, 184, 0.25)";
    g.beginPath();
    g.moveTo(480, h * 0.14);
    g.lineTo(540, h * 0.45);
    g.lineTo(440, h * 0.36);
    g.closePath();
    g.fill();

    g.beginPath();
    g.moveTo(860, h * 0.20);
    g.lineTo(920, h * 0.46);
    g.lineTo(820, h * 0.38);
    g.closePath();
    g.fill();
  });

  const nearHillTile = createOffscreen(1200, 220, (g, w, h) => {
    g.fillStyle = "#15803d";
    g.beginPath();
    g.moveTo(0, h);
    g.lineTo(0, h * 0.56);
    g.bezierCurveTo(200, h * 0.30, 380, h * 0.62, 600, h * 0.44);
    g.bezierCurveTo(820, h * 0.26, 1020, h * 0.60, 1200, h * 0.56);
    g.lineTo(1200, h);
    g.closePath();
    g.fill();

    const treePositions = [70, 190, 310, 460, 590, 740, 880, 1030, 1140];
    treePositions.forEach((tx, idx) => {
      const ty = h * 0.52 + Math.sin(idx * 1.4) * 14;
      const scale = 0.85 + (idx % 3) * 0.15;
      g.save();
      g.translate(tx, ty);
      g.scale(scale, scale);

      g.fillStyle = "#451a03";
      g.fillRect(-3, 0, 6, 16);

      g.fillStyle = "#166534";
      g.beginPath();
      g.moveTo(0, -28);
      g.lineTo(15, -4);
      g.lineTo(-15, -4);
      g.closePath();
      g.fill();

      g.fillStyle = "#22c55e";
      g.beginPath();
      g.moveTo(0, -38);
      g.lineTo(12, -16);
      g.lineTo(-12, -16);
      g.closePath();
      g.fill();

      g.restore();
    });
  });

  // --- ZONE 2: PEDESAAN ---
  const farVillageTile = createOffscreen(1200, 260, (g, w, h) => {
    g.fillStyle = "#475569";
    g.beginPath();
    g.moveTo(0, h);
    g.lineTo(0, h * 0.65);
    g.bezierCurveTo(280, h * 0.42, 540, h * 0.68, 820, h * 0.46);
    g.bezierCurveTo(1000, h * 0.36, 1120, h * 0.58, 1200, h * 0.65);
    g.lineTo(1200, h);
    g.closePath();
    g.fill();
  });

  const nearVillageTile = createOffscreen(1200, 220, (g, w, h) => {
    g.fillStyle = "#65a30d";
    g.beginPath();
    g.moveTo(0, h);
    g.lineTo(0, h * 0.60);
    g.bezierCurveTo(300, h * 0.48, 600, h * 0.64, 900, h * 0.50);
    g.bezierCurveTo(1050, h * 0.44, 1140, h * 0.56, 1200, h * 0.60);
    g.lineTo(1200, h);
    g.closePath();
    g.fill();

    g.strokeStyle = "#4d7c0f";
    g.lineWidth = 2.5;
    for (let row = 0; row < 3; row++) {
      const ry = h * (0.62 + row * 0.08);
      g.beginPath();
      g.moveTo(0, ry);
      g.bezierCurveTo(400, ry - 12, 800, ry + 10, 1200, ry - 4);
      g.stroke();
    }

    const clusters = [130, 440, 770, 1050];
    clusters.forEach((cx, i) => {
      const baseY = h * 0.58 + (i % 2) * 8;
      for (let k = 0; k < 2; k++) {
        const hx = cx + k * 56;
        g.fillStyle = k === 0 ? "#fef3c7" : "#e2e8f0";
        g.fillRect(hx, baseY - 22, 42, 22);
        g.fillStyle = k === 0 ? "#b45309" : "#9a3412";
        g.beginPath();
        g.moveTo(hx - 5, baseY - 22);
        g.lineTo(hx + 21, baseY - 36);
        g.lineTo(hx + 47, baseY - 22);
        g.closePath();
        g.fill();
        g.fillStyle = "#facc15";
        g.fillRect(hx + 10, baseY - 15, 8, 8);
        g.fillRect(hx + 24, baseY - 15, 8, 8);
      }
      const px = cx - 18;
      g.strokeStyle = "#78350f";
      g.lineWidth = 3.5;
      g.beginPath();
      g.moveTo(px, baseY);
      g.quadraticCurveTo(px - 6, baseY - 28, px + 4, baseY - 50);
      g.stroke();
      g.fillStyle = "#15803d";
      for (let a = -2.4; a <= 0.6; a += 0.75) {
        g.beginPath();
        g.ellipse(px + 4 + Math.cos(a) * 12, baseY - 50 + Math.sin(a) * 6, 13, 3.5, a, 0, Math.PI * 2);
        g.fill();
      }
    });
  });

  // --- ZONE 3: PERKOTAAN ---
  const farCityTile = createOffscreen(1200, 260, (g, w, h) => {
    const towers = [
      { x: 20, w: 68, h: 155, c: "#1e293b" },
      { x: 96, w: 54, h: 120, c: "#334155" },
      { x: 162, w: 82, h: 185, c: "#0f172a", spire: true },
      { x: 256, w: 62, h: 135, c: "#1e293b" },
      { x: 332, w: 90, h: 168, c: "#334155" },
      { x: 438, w: 58, h: 112, c: "#1e293b" },
      { x: 510, w: 76, h: 195, c: "#0f172a", spire: true },
      { x: 600, w: 64, h: 140, c: "#334155" },
      { x: 678, w: 86, h: 162, c: "#1e293b" },
      { x: 780, w: 56, h: 124, c: "#334155" },
      { x: 850, w: 88, h: 180, c: "#0f172a", spire: true },
      { x: 952, w: 66, h: 138, c: "#1e293b" },
      { x: 1032, w: 78, h: 156, c: "#334155" },
      { x: 1122, w: 62, h: 118, c: "#1e293b" },
    ];

    towers.forEach((t) => {
      const topY = h - t.h;
      g.fillStyle = t.c;
      g.fillRect(t.x, topY, t.w, t.h);

      if (t.spire) {
        g.strokeStyle = "#94a3b8";
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(t.x + t.w / 2, topY);
        g.lineTo(t.x + t.w / 2, topY - 24);
        g.stroke();
        g.fillStyle = "#ef4444";
        g.beginPath();
        g.arc(t.x + t.w / 2, topY - 25, 2.5, 0, Math.PI * 2);
        g.fill();
      }

      g.fillStyle = "rgba(254, 240, 138, 0.42)";
      for (let wy = topY + 12; wy < h - 38; wy += 14) {
        for (let wx = t.x + 10; wx < t.x + t.w - 12; wx += 14) {
          if ((wx + wy) % 3 !== 0) {
            g.fillRect(wx, wy, 7, 7);
          }
        }
      }
    });
  });

  const nearCityTile = createOffscreen(1200, 220, (g, w, h) => {
    const blocks = [
      { x: 15, w: 110, h: 95, c: "#475569", accent: "#0284c7" },
      { x: 145, w: 95, h: 78, c: "#64748b", accent: "#f59e0b" },
      { x: 265, w: 130, h: 108, c: "#334155", accent: "#38bdf8" },
      { x: 425, w: 100, h: 82, c: "#475569", accent: "#10b981" },
      { x: 550, w: 125, h: 102, c: "#334155", accent: "#0284c7" },
      { x: 705, w: 98, h: 84, c: "#64748b", accent: "#f97316" },
      { x: 830, w: 135, h: 112, c: "#334155", accent: "#38bdf8" },
      { x: 995, w: 105, h: 86, c: "#475569", accent: "#eab308" },
      { x: 1115, w: 75, h: 76, c: "#64748b", accent: "#0284c7" },
    ];

    blocks.forEach((b) => {
      const topY = h - b.h;
      g.fillStyle = b.c;
      g.fillRect(b.x, topY, b.w, b.h);
      g.fillStyle = b.accent;
      g.fillRect(b.x, topY, b.w, 6);
      g.fillStyle = "#bae6fd";
      for (let wy = topY + 14; wy < h - 32; wy += 16) {
        for (let wx = b.x + 12; wx < b.x + b.w - 16; wx += 20) {
          g.fillRect(wx, wy, 12, 9);
        }
      }
    });
  });

  // Heavy-Duty 2D Vector Bus/Truck Wheel
  const wheelSprite = createOffscreen(180, 180, (g, w, h) => {
    const cx = w / 2;
    const cy = h / 2;
    const outerR = 82;
    const rimOuterR = 50;
    const dishR = 43;

    g.fillStyle = "#090d16";
    const treadCount = 32;
    for (let i = 0; i < treadCount; i++) {
      const a = (i * Math.PI * 2) / treadCount;
      g.save();
      g.translate(cx, cy);
      g.rotate(a);
      g.fillRect(outerR - 3, -2.8, 4.4, 5.6);
      g.restore();
    }

    const tireGrad = g.createRadialGradient(cx, cy, rimOuterR - 2, cx, cy, outerR);
    tireGrad.addColorStop(0.0, "#0f172a");
    tireGrad.addColorStop(0.38, "#1e293b");
    tireGrad.addColorStop(0.78, "#111827");
    tireGrad.addColorStop(1.0, "#090d16");
    g.fillStyle = tireGrad;
    g.beginPath();
    g.arc(cx, cy, outerR, 0, Math.PI * 2);
    g.fill();

    g.strokeStyle = "rgba(148, 163, 184, 0.22)";
    g.lineWidth = 2;
    g.beginPath();
    g.arc(cx, cy, outerR - 11, 0, Math.PI * 2);
    g.stroke();

    const lipGrad = g.createLinearGradient(cx - rimOuterR, cy - rimOuterR, cx + rimOuterR, cy + rimOuterR);
    lipGrad.addColorStop(0, "#ffffff");
    lipGrad.addColorStop(0.5, "#cbd5e1");
    lipGrad.addColorStop(1, "#64748b");
    g.fillStyle = lipGrad;
    g.beginPath();
    g.arc(cx, cy, rimOuterR, 0, Math.PI * 2);
    g.fill();

    const dishGrad = g.createRadialGradient(cx - 8, cy - 8, 10, cx, cy, dishR);
    dishGrad.addColorStop(0, "#cbd5e1");
    dishGrad.addColorStop(0.65, "#64748b");
    dishGrad.addColorStop(1, "#1e293b");
    g.fillStyle = dishGrad;
    g.beginPath();
    g.arc(cx, cy, dishR, 0, Math.PI * 2);
    g.fill();

    const ventCount = 10;
    const ventDist = 31.5;
    const ventR = 5.0;
    for (let i = 0; i < ventCount; i++) {
      const a = (i * Math.PI * 2) / ventCount;
      const vx = cx + Math.cos(a) * ventDist;
      const vy = cy + Math.sin(a) * ventDist;
      g.fillStyle = "#090d16";
      g.beginPath();
      g.arc(vx, vy, ventR, 0, Math.PI * 2);
      g.fill();
    }

    const hubGrad = g.createLinearGradient(cx - 18, cy - 18, cx + 18, cy + 18);
    hubGrad.addColorStop(0, "#f8fafc");
    hubGrad.addColorStop(1, "#64748b");
    g.fillStyle = hubGrad;
    g.beginPath();
    g.arc(cx, cy, 22, 0, Math.PI * 2);
    g.fill();

    const lugDist = 18.2;
    for (let i = 0; i < 10; i++) {
      const a = (i * Math.PI * 2) / 10 + Math.PI / 10;
      const lx = cx + Math.cos(a) * lugDist;
      const ly = cy + Math.sin(a) * lugDist;
      g.fillStyle = "#0f172a";
      g.beginPath();
      g.arc(lx, ly, 2.5, 0, Math.PI * 2);
      g.fill();
    }

    g.fillStyle = "#1e293b";
    g.beginPath();
    g.arc(cx, cy, 12.5, 0, Math.PI * 2);
    g.fill();

    g.fillStyle = "#0284c7";
    g.beginPath();
    g.arc(cx, cy, 5, 0, Math.PI * 2);
    g.fill();
  });

  // Passenger Car 5-Spoke Alloy Wheel Sprite
  const carWheelSprite = createOffscreen(120, 120, (g, w, h) => {
    const cx = w / 2;
    const cy = h / 2;
    const outerR = 54;
    const rimR = 36;

    g.fillStyle = "#0f172a";
    g.beginPath();
    g.arc(cx, cy, outerR, 0, Math.PI * 2);
    g.fill();

    g.strokeStyle = "#1e293b";
    g.lineWidth = 4;
    g.beginPath();
    g.arc(cx, cy, outerR - 7, 0, Math.PI * 2);
    g.stroke();

    g.fillStyle = "#e2e8f0";
    g.beginPath();
    g.arc(cx, cy, rimR, 0, Math.PI * 2);
    g.fill();

    g.fillStyle = "#1e293b";
    g.beginPath();
    g.arc(cx, cy, rimR - 4, 0, Math.PI * 2);
    g.fill();

    g.strokeStyle = "#cbd5e1";
    g.lineWidth = 6.5;
    g.lineCap = "round";
    for (let i = 0; i < 5; i++) {
      const a = (i * Math.PI * 2) / 5;
      g.beginPath();
      g.moveTo(cx, cy);
      g.lineTo(cx + Math.cos(a) * (rimR - 4), cy + Math.sin(a) * (rimR - 4));
      g.stroke();
    }

    g.fillStyle = "#f8fafc";
    g.beginPath();
    g.arc(cx, cy, 9, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#0f172a";
    g.beginPath();
    g.arc(cx, cy, 4, 0, Math.PI * 2);
    g.fill();
  });

  // Modern Indonesian High-Decker Coach (2D Vector, ground-anchored at y = 0)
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

  function drawVectorBus(g, engineOn, braking, lampsOn, isReversing = false) {
    g.save();
    g.scale(BUS_SCALE, BUS_SCALE);

    const lightsActive = engineOn;
    const nightLightsActive = engineOn && lampsOn;

    // 1. Dark Inner Wheel Wells (Clean & Sharp)
    [-185, 215].forEach((ax) => {
      g.fillStyle = "#090d16";
      g.beginPath();
      g.arc(ax, ARCH_CENTER_Y, ARCH_RADIUS, Math.PI * 0.92, Math.PI * 2.08, false);
      g.lineTo(ax + ARCH_RADIUS, -16);
      g.lineTo(ax - ARCH_RADIUS, -16);
      g.closePath();
      g.fill();
    });

    // 2. Twin Aerodynamic Roof AC Condenser Pods (Maroon & Silver + Neon Strip)
    const acGrad = g.createLinearGradient(0, -220, 0, -205);
    acGrad.addColorStop(0, "#f1f5f9");
    acGrad.addColorStop(0.55, "#cbd5e1");
    acGrad.addColorStop(1, "#7f1d1d");
    g.fillStyle = acGrad;
    g.beginPath();
    g.moveTo(-115, -206);
    g.lineTo(-96, -219);
    g.lineTo(132, -219);
    g.lineTo(154, -206);
    g.closePath();
    g.fill();
    g.strokeStyle = "#4c0519";
    g.lineWidth = 2.5;
    g.stroke();

    g.fillStyle = "#4c0519";
    for (let vx = -78; vx <= 112; vx += 24) {
      g.beginPath();
      g.roundRect(vx, -215, 16, 5, 2);
      g.fill();
    }

    if (lightsActive) {
      g.strokeStyle = "rgba(125, 211, 252, 0.55)";
      g.lineWidth = 1.6;
      g.beginPath();
      g.moveTo(-92, -210);
      g.lineTo(128, -210);
      g.stroke();
    }

    // Rear aerodynamic roof spoiler (Merah Maroon)
    g.fillStyle = "#4c0519";
    g.beginPath();
    g.moveTo(-396, -202);
    g.lineTo(-405, -212);
    g.lineTo(-370, -207);
    g.closePath();
    g.fill();

    // 3. Main Body Shell (BMS Trans: Kombinasi Merah & Merah Maroon)
    const bodyGrad = g.createLinearGradient(0, -206, 0, -20);
    bodyGrad.addColorStop(0.0, "#ef4444");   // Merah cerah atas
    bodyGrad.addColorStop(0.38, "#dc2626");  // Merah menyala tengah
    bodyGrad.addColorStop(0.72, "#991b1b");  // Merah tua
    bodyGrad.addColorStop(1.0, "#580c1f");   // Merah maroon dalam bawah
    g.fillStyle = bodyGrad;
    traceBusBodyPath(g);
    g.fill();

    // 4. Livery Graphics Merah Maroon & Tulisan "BMS Trans" Besar
    g.save();
    traceBusBodyPath(g);
    g.clip();

    // Atap & mahkota atas aksen Merah Maroon
    g.fillStyle = "#580c1f";
    g.fillRect(-410, -208, 820, 22);

    // Side skirt bawah Merah Maroon Gelap
    g.fillStyle = "#3f0716";
    g.fillRect(-410, -35, 820, 19);

    // Garis list emas metalik pemisah skirt
    g.fillStyle = "#facc15";
    g.fillRect(-410, -38, 820, 3.2);

    // Gelombang livery bodi samping Merah Maroon
    g.fillStyle = "#6b0f1a";
    g.beginPath();
    g.moveTo(-405, -124);
    g.bezierCurveTo(-185, -104, 115, -82, 405, -72);
    g.lineTo(405, -38);
    g.lineTo(-405, -38);
    g.closePath();
    g.fill();

    // Gelombang aksen Merah Terang & Putih Mutiara
    g.fillStyle = "#fff1f2";
    g.beginPath();
    g.moveTo(-405, -115);
    g.bezierCurveTo(-150, -91, 140, -73, 405, -63);
    g.lineTo(405, -51);
    g.bezierCurveTo(130, -59, -160, -77, -405, -99);
    g.closePath();
    g.fill();

    // List garis emas & merah menyala di sepanjang bodi
    g.strokeStyle = "#facc15";
    g.lineWidth = 3.5;
    g.beginPath();
    g.moveTo(-405, -117);
    g.bezierCurveTo(-150, -93, 140, -75, 405, -65);
    g.stroke();



    // Tulisan "BMS Trans" BESAR & JELAS di bodi samping bus
    g.save();
    g.translate(-95, -78);
    g.rotate(0.045);

    // Latar plakat maroon elegan dengan bingkai emas
    const plaqueGrad = g.createLinearGradient(-145, -24, 145, 24);
    plaqueGrad.addColorStop(0, "rgba(63, 7, 22, 0.90)");
    plaqueGrad.addColorStop(0.5, "rgba(127, 29, 29, 0.88)");
    plaqueGrad.addColorStop(1, "rgba(63, 7, 22, 0.90)");
    g.fillStyle = plaqueGrad;
    g.beginPath();
    g.roundRect(-146, -24, 292, 46, 9);
    g.fill();

    g.strokeStyle = "#facc15";
    g.lineWidth = 2.4;
    g.stroke();



    // Bayangan teks tegas
    g.font = "600 33px system-ui, -apple-system, sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillStyle = "rgba(24, 3, 10, 0.92)";
    g.fillText("BMS Trans", 2, -2);

    // Teks utama "BMS Trans" putih cerah bergradasi emas lembut
    const textGrad = g.createLinearGradient(0, -18, 0, 10);
    textGrad.addColorStop(0, "#ffffff");
    textGrad.addColorStop(0.75, "#fef2f2");
    textGrad.addColorStop(1, "#fde68a");
    g.fillStyle = textGrad;
    g.fillText("BMS Trans", 0, -4);

    // Sub-label kecil "EXECUTIVE COACH" di bawah tulisan BMS Trans
    g.fillStyle = "#facc15";
    g.font = "600 8.5px system-ui, -apple-system, sans-serif";
    g.fillText("E X E C U T I V E   C O A C H", 0, 15);
    g.restore();

    g.restore();

    g.lineWidth = 3.5;
    g.strokeStyle = "#2d0611";
    traceBusBodyPath(g);
    g.stroke();

    // 5. Black & Maroon Fender Flares
    [-185, 215].forEach((ax) => {
      g.strokeStyle = "#18040a";
      g.lineWidth = 5.5;
      g.beginPath();
      g.arc(ax, ARCH_CENTER_Y, ARCH_RADIUS, Math.PI - ARCH_START_ANG, ARCH_START_ANG, false);
      g.stroke();

      g.strokeStyle = "#facc15";
      g.lineWidth = 1.4;
      g.beginPath();
      g.arc(ax, ARCH_CENTER_Y, ARCH_RADIUS + 3, Math.PI - ARCH_START_ANG, ARCH_START_ANG, false);
      g.stroke();
    });

    // 6. Panoramic Smoked-Glass Windows + Interior Cabin Lighting
    const glassGrad = g.createLinearGradient(0, -190, 0, -114);
    glassGrad.addColorStop(0, "#090d16");
    glassGrad.addColorStop(0.55, "#1e293b");
    glassGrad.addColorStop(1, "#0f172a");

    g.fillStyle = glassGrad;
    g.beginPath();
    g.moveTo(-368, -184);
    g.lineTo(222, -184);
    g.lineTo(222, -116);
    g.lineTo(-368, -124);
    g.closePath();
    g.fill();

    g.save();
    g.beginPath();
    g.moveTo(-368, -184);
    g.lineTo(222, -184);
    g.lineTo(222, -116);
    g.lineTo(-368, -124);
    g.closePath();
    g.clip();

    // Strip LED plafon kabin tipis & elegan saat malam/hujan dengan mesin menyala
    if (nightLightsActive) {
      g.fillStyle = "rgba(224, 242, 254, 0.36)";
      g.fillRect(-365, -182, 585, 2.2);
    }

    g.fillStyle = "rgba(186, 230, 253, 0.14)";
    for (let rx = -340; rx < 220; rx += 115) {
      g.beginPath();
      g.moveTo(rx, -186);
      g.lineTo(rx + 36, -186);
      g.lineTo(rx + 8, -114);
      g.lineTo(rx - 22, -114);
      g.closePath();
      g.fill();
    }

    g.fillStyle = "rgba(9, 13, 22, 0.88)";
    for (let px = -290; px <= 160; px += 74) {
      g.fillRect(px, -186, 5, 72);
    }
    g.restore();

    g.strokeStyle = "#facc15";
    g.lineWidth = 1.8;
    g.beginPath();
    g.moveTo(-368, -184);
    g.lineTo(222, -184);
    g.stroke();

    // 7. Driver Side Window (Sisi Kanan Pengemudi — pintu penumpang berada di sisi kiri bus)
    g.fillStyle = glassGrad;
    g.beginPath();
    g.moveTo(230, -184);
    g.lineTo(286, -184);
    g.lineTo(286, -110);
    g.lineTo(230, -115);
    g.closePath();
    g.fill();

    g.save();
    g.beginPath();
    g.moveTo(230, -184);
    g.lineTo(286, -184);
    g.lineTo(286, -110);
    g.lineTo(230, -115);
    g.closePath();
    g.clip();

    if (nightLightsActive) {
      g.fillStyle = "rgba(224, 242, 254, 0.32)";
      g.fillRect(232, -182, 52, 2.2);
    }

    // Pantulan kaca jendela samping pengemudi
    g.fillStyle = "rgba(186, 230, 253, 0.16)";
    g.beginPath();
    g.moveTo(244, -186);
    g.lineTo(266, -186);
    g.lineTo(250, -110);
    g.lineTo(232, -110);
    g.closePath();
    g.fill();
    g.restore();

    g.strokeStyle = "#facc15";
    g.lineWidth = 1.8;
    g.beginPath();
    g.moveTo(230, -184);
    g.lineTo(286, -184);
    g.stroke();

    // 8. Front Windshield + Illuminated Destination Sign + Topi Strobo LED
    g.fillStyle = glassGrad;
    g.beginPath();
    g.moveTo(296, -186);
    g.lineTo(366, -186);
    g.quadraticCurveTo(378, -172, 392, -96);
    g.lineTo(296, -98);
    g.closePath();
    g.fill();

    // Lampu Topi / Marker Atas Kaca Depan (titik LED kecil & tajam)
    if (lightsActive) {
      const stroboPhase = Math.floor(simTime * 8) % 3;
      const stroboCols = ["#ef4444", "#facc15", "#38bdf8"];
      for (let si = 0; si < 3; si++) {
        const sx = 344 + si * 11;
        const isPeak = stroboPhase === si;
        g.fillStyle = isPeak ? stroboCols[si] : "rgba(148, 163, 184, 0.45)";
        g.beginPath();
        g.arc(sx, -196, isPeak ? 2.6 : 1.8, 0, Math.PI * 2);
        g.fill();
      }
    }

    g.fillStyle = "rgba(51, 65, 85, 0.75)";
    g.beginPath();
    g.roundRect(312, -142, 16, 44, 6);
    g.fill();
    g.strokeStyle = "rgba(148, 163, 184, 0.55)";
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(352, -102);
    g.lineTo(344, -124);
    g.stroke();

    g.fillStyle = "rgba(224, 242, 254, 0.22)";
    g.beginPath();
    g.moveTo(312, -184);
    g.lineTo(336, -184);
    g.lineTo(324, -100);
    g.lineTo(304, -100);
    g.closePath();
    g.fill();

    // Papan Trayek LED Depan ("BMS TRANS") menyala tajam saat mesin aktif
    g.fillStyle = lightsActive ? "#1e1b18" : "#f8fafc";
    g.beginPath();
    g.moveTo(294, -153);
    g.lineTo(382, -151);
    g.lineTo(384, -140);
    g.lineTo(294, -142);
    g.closePath();
    g.fill();
    g.strokeStyle = lightsActive ? "#facc15" : "#dc2626";
    g.lineWidth = 2;
    g.stroke();

    if (lightsActive) {
      g.fillStyle = "#fde047";
      g.font = "600 7.5px system-ui, sans-serif";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText("BMS TRANS", 338, -146.5);
    }

    // Pilar pemisah kaca depan & jendela pengemudi (Merah Maroon)
    g.fillStyle = "#580c1f";
    g.beginPath();
    g.moveTo(286, -186);
    g.lineTo(298, -186);
    g.lineTo(298, -98);
    g.lineTo(286, -110);
    g.closePath();
    g.fill();

    // 9. Luggage Compartment & Rear Louvers
    g.strokeStyle = "rgba(250, 204, 21, 0.45)";
    g.lineWidth = 1.6;
    const bagPanels = [-135, -60, 15, 90, 165];
    for (let i = 0; i < bagPanels.length - 1; i++) {
      const bx = bagPanels[i];
      const bw = bagPanels[i + 1] - bx - 4;
      g.strokeRect(bx, -84, bw, 42);
      g.fillStyle = "#facc15";
      g.fillRect(bx + bw / 2 - 7, -50, 14, 4);
    }

    g.fillStyle = "#2d0611";
    for (let ly = -82; ly <= -50; ly += 7) {
      g.fillRect(-376, ly, 42, 3.5);
    }

    // Side Marker LEDs (kecil & tajam tanpa lingkaran kabut)
    [-330, -290, -25, 165, 315].forEach((mx) => {
      g.fillStyle = lightsActive ? "#fbbf24" : "#92400e";
      g.beginPath();
      g.roundRect(mx, -30, 10, 4.5, 2);
      g.fill();
    });

    // 10. Spion Tanduk Mirror (Merah & Maroon + Aksen Emas)
    g.strokeStyle = "#18040a";
    g.lineWidth = 4.5;
    g.lineCap = "round";
    g.beginPath();
    g.moveTo(366, -172);
    g.quadraticCurveTo(408, -182, 415, -148);
    g.stroke();

    g.strokeStyle = "#94a3b8";
    g.lineWidth = 2.5;
    g.beginPath();
    g.moveTo(378, -144);
    g.lineTo(412, -140);
    g.stroke();

    g.fillStyle = "#991b1b";
    g.beginPath();
    g.roundRect(407, -154, 14, 34, 6);
    g.fill();
    g.strokeStyle = "#facc15";
    g.lineWidth = 1.8;
    g.stroke();

    // 11. Dual LED Projector Headlight, DRL & Focused Low-Beam Light Cone
    g.fillStyle = "#0f172a";
    g.beginPath();
    g.moveTo(374, -62);
    g.lineTo(397, -57);
    g.lineTo(396, -37);
    g.lineTo(372, -39);
    g.closePath();
    g.fill();

    // Dual Projector Lenses
    g.fillStyle = lightsActive ? "#ffffff" : "#cbd5e1";
    g.beginPath();
    g.arc(389, -49, 5.2, 0, Math.PI * 2);
    g.arc(379, -50, 4.2, 0, Math.PI * 2);
    g.fill();

    // Foglamp bawah bumper
    g.fillStyle = lightsActive ? "#fde047" : "#94a3b8";
    g.beginPath();
    g.arc(391, -30, 3.6, 0, Math.PI * 2);
    g.fill();

    // Alis DRL LED Putih-Biru Tajam
    g.strokeStyle = lightsActive ? "#7dd3fc" : "#94a3b8";
    g.lineWidth = 2.6;
    g.beginPath();
    g.moveTo(374, -58);
    g.lineTo(395, -54);
    g.stroke();

    if (lightsActive) {
      g.save();
      g.globalCompositeOperation = "lighter";

      // Kilau lensa kecil & fokus (tidak menutupi bodi depan bus)
      const lensSparkle = g.createRadialGradient(389, -49, 1, 389, -49, 13);
      lensSparkle.addColorStop(0, "rgba(255, 255, 255, 0.85)");
      lensSparkle.addColorStop(0.5, "rgba(186, 230, 253, 0.25)");
      lensSparkle.addColorStop(1, "rgba(186, 230, 253, 0.0)");
      g.fillStyle = lensSparkle;
      g.beginPath();
      g.arc(389, -49, 13, 0, Math.PI * 2);
      g.fill();

      // Sorot lampu rendah (low-beam) fokus ke aspal depan saat malam/hujan
      if (nightLightsActive) {
        const beamReach = 285;
        const beam = g.createLinearGradient(397, -46, 397 + beamReach, -10);
        beam.addColorStop(0.0, "rgba(254, 252, 232, 0.24)");
        beam.addColorStop(0.55, "rgba(224, 242, 254, 0.08)");
        beam.addColorStop(1.0, "rgba(224, 242, 254, 0.0)");
        g.fillStyle = beam;
        g.beginPath();
        g.moveTo(397, -51);
        g.lineTo(397 + beamReach, -34);
        g.lineTo(397 + beamReach, 6);
        g.lineTo(397, -33);
        g.closePath();
        g.fill();
      }

      g.restore();
    }

    // 12. LED Taillight, Brake Light & Reverse Light
    g.fillStyle = braking ? "#ff2a2a" : lightsActive ? "#f43f5e" : "#881337";
    g.beginPath();
    g.roundRect(-397, -78, 12, 36, 4);
    g.fill();

    // Lampu Mundur Putih (menyala saat gigi R aktif)
    if (isReversing && engineOn) {
      g.fillStyle = "#ffffff";
      g.beginPath();
      g.roundRect(-397, -40, 11, 9, 2);
      g.fill();
    }

    if (braking || lightsActive || (isReversing && engineOn)) {
      g.save();
      g.globalCompositeOperation = "lighter";

      if (braking || lightsActive) {
        g.fillStyle = braking ? "rgba(255, 42, 42, 0.45)" : "rgba(244, 63, 94, 0.20)";
        g.beginPath();
        g.arc(-395, -60, braking ? 20 : 12, 0, Math.PI * 2);
        g.fill();
      }

      if (braking) {
        g.fillStyle = "#ff2a2a";
        g.beginPath();
        g.arc(-402, -209, 4.5, 0, Math.PI * 2);
        g.fill();
      }

      if (isReversing && engineOn) {
        const revBeam = g.createLinearGradient(-397, -36, -485, -18);
        revBeam.addColorStop(0, "rgba(255, 255, 255, 0.30)");
        revBeam.addColorStop(1, "rgba(255, 255, 255, 0.0)");
        g.fillStyle = revBeam;
        g.beginPath();
        g.moveTo(-397, -40);
        g.lineTo(-485, -36);
        g.lineTo(-485, -6);
        g.lineTo(-397, -31);
        g.closePath();
        g.fill();
      }

      g.restore();
    }

    g.fillStyle = "#334155";
    g.beginPath();
    g.roundRect(-406, -30, 20, 8, 3);
    g.fill();

    g.restore();
  }

  // =========================================================================
  // 5. SMART NPC VEHICLE RENDERER (CARS +14% & FULL-SCALE HEAVY BOX TRUCK)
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
        { top: "#f1f5f9", mid: "#cbd5e1", bot: "#64748b" },
        { top: "#ef4444", mid: "#dc2626", bot: "#7f1d1d" },
        { top: "#3b82f6", mid: "#2563eb", bot: "#1e3a8a" },
        { top: "#334155", mid: "#1e293b", bot: "#090d16" },
      ],
    },
    {
      type: "mpv",
      scale: CAR_SCALE_BOOST,
      halfLen: Math.round(49 * CAR_SCALE_BOOST),
      wheelR: 7.0 * CAR_SCALE_BOOST,
      axles: [-29, 29],
      colors: [
        { top: "#ffffff", mid: "#e2e8f0", bot: "#94a3b8" },
        { top: "#fde68a", mid: "#d97706", bot: "#78350f" },
        { top: "#94a3b8", mid: "#475569", bot: "#1e293b" },
      ],
    },
    {
      type: "suv",
      scale: CAR_SCALE_BOOST,
      halfLen: Math.round(51 * CAR_SCALE_BOOST),
      wheelR: 7.8 * CAR_SCALE_BOOST,
      axles: [-30, 30],
      colors: [
        { top: "#1e293b", mid: "#0f172a", bot: "#020617" },
        { top: "#22c55e", mid: "#15803d", bot: "#052e16" },
        { top: "#f97316", mid: "#c2410c", bot: "#431407" },
      ],
    },
    {
      type: "truck",
      scale: 1.0,
      halfLen: 119,
      wheelR: 10.0,
      axles: [-82, -58, 82],
      colors: [
        { top: "#facc15", mid: "#eab308", bot: "#a16207", boxTop: "#ffffff", boxBot: "#cbd5e1", stripe: "#0284c7" },
        { top: "#ef4444", mid: "#dc2626", bot: "#7f1d1d", boxTop: "#f8fafc", boxBot: "#cbd5e1", stripe: "#dc2626" },
        { top: "#38bdf8", mid: "#0284c7", bot: "#0369a1", boxTop: "#ffffff", boxBot: "#e2e8f0", stripe: "#f59e0b" },
      ],
    },
    {
      type: "motorcycle",
      scale: 1.0,
      halfLen: 22,
      wheelR: 5.4,
      axles: [-12, 12],
      colors: [
        { top: "#f8fafc", mid: "#cbd5e1", bot: "#475569", jacket: "#0284c7", helmet: "#f8fafc" },
        { top: "#ef4444", mid: "#dc2626", bot: "#7f1d1d", jacket: "#1e293b", helmet: "#ef4444" },
        { top: "#0f172a", mid: "#1e293b", bot: "#020617", jacket: "#10b981", helmet: "#facc15" },
      ],
    },
    {
      type: "bus",
      scale: BUS_SCALE,
      halfLen: Math.round(396 * BUS_SCALE),
      wheelR: WHEEL_RADIUS,
      axles: [-185, 215],
      colors: [
        { top: "#ffffff", mid: "#f1f5f9", bot: "#cbd5e1", skirt: "#94a3b8" }, // Putih polos
        { top: "#38bdf8", mid: "#0284c7", bot: "#0369a1", skirt: "#075985" }, // Biru polos
        { top: "#facc15", mid: "#eab308", bot: "#ca8a04", skirt: "#854d0e" }, // Kuning polos
        { top: "#4ade80", mid: "#16a34a", bot: "#15803d", skirt: "#14532d" }, // Hijau polos
        { top: "#f87171", mid: "#dc2626", bot: "#b91c1c", skirt: "#7f1d1d" }, // Merah polos
        { top: "#c084fc", mid: "#9333ea", bot: "#7e22ce", skirt: "#581c87" }, // Ungu polos
        { top: "#94a3b8", mid: "#64748b", bot: "#475569", skirt: "#334155" }, // Abu-abu polos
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

    // Contact shadow
    g.fillStyle = "rgba(9, 13, 22, 0.42)";
    g.beginPath();
    g.ellipse(0, 0, m.halfLen + 2, m.type === "truck" ? 3.8 : 2.8, 0, 0, Math.PI * 2);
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

      // Ruang roda gelap
      [-185, 215].forEach((ax) => {
        g.fillStyle = "#090d16";
        g.beginPath();
        g.arc(ax, ARCH_CENTER_Y, ARCH_RADIUS, Math.PI * 0.92, Math.PI * 2.08, false);
        g.lineTo(ax + ARCH_RADIUS, -16);
        g.lineTo(ax - ARCH_RADIUS, -16);
        g.closePath();
        g.fill();
      });

      // AC atap polos sewarna bodi
      g.fillStyle = pal.mid;
      g.beginPath();
      g.moveTo(-110, -206);
      g.lineTo(-92, -218);
      g.lineTo(128, -218);
      g.lineTo(148, -206);
      g.closePath();
      g.fill();
      g.strokeStyle = pal.skirt || pal.bot;
      g.lineWidth = 2;
      g.stroke();

      // Bodi utama bus warna polos bersih tanpa corak/tulisan
      const plainGrad = g.createLinearGradient(0, -206, 0, -20);
      plainGrad.addColorStop(0.0, pal.top);
      plainGrad.addColorStop(0.55, pal.mid);
      plainGrad.addColorStop(1.0, pal.bot);
      g.fillStyle = plainGrad;
      traceBusBodyPath(g);
      g.fill();

      // Side skirt bawah polos
      g.save();
      traceBusBodyPath(g);
      g.clip();
      g.fillStyle = pal.skirt || pal.bot;
      g.fillRect(-410, -34, 820, 18);
      g.restore();

      g.lineWidth = 3;
      g.strokeStyle = "#1e293b";
      traceBusBodyPath(g);
      g.stroke();

      // Fender roda
      [-185, 215].forEach((ax) => {
        g.strokeStyle = "#1e293b";
        g.lineWidth = 5;
        g.beginPath();
        g.arc(ax, ARCH_CENTER_Y, ARCH_RADIUS, Math.PI - ARCH_START_ANG, ARCH_START_ANG, false);
        g.stroke();
      });

      // Kaca jendela samping & depan gelap elegan
      const glassGrad = g.createLinearGradient(0, -188, 0, -110);
      glassGrad.addColorStop(0, "#090d16");
      glassGrad.addColorStop(0.6, "#1e293b");
      glassGrad.addColorStop(1, "#0f172a");

      // Jendela penumpang
      g.fillStyle = glassGrad;
      g.beginPath();
      g.moveTo(-368, -184);
      g.lineTo(286, -184);
      g.lineTo(286, -110);
      g.lineTo(-368, -124);
      g.closePath();
      g.fill();

      // Pilar kaca hitam tipis
      g.fillStyle = "rgba(9, 13, 22, 0.88)";
      for (let px = -290; px <= 230; px += 74) {
        g.fillRect(px, -186, 5, 74);
      }

      // Kaca depan
      g.fillStyle = glassGrad;
      g.beginPath();
      g.moveTo(296, -186);
      g.lineTo(366, -186);
      g.quadraticCurveTo(378, -172, 392, -96);
      g.lineTo(296, -98);
      g.closePath();
      g.fill();

      // Spion tanduk polos
      g.strokeStyle = "#1e293b";
      g.lineWidth = 4;
      g.beginPath();
      g.moveTo(366, -172);
      g.quadraticCurveTo(406, -180, 412, -148);
      g.stroke();
      g.fillStyle = pal.mid;
      g.beginPath();
      g.roundRect(405, -153, 13, 32, 5);
      g.fill();

      // Lampu depan & belakang NPC Bus
      g.fillStyle = lampsOn ? "#ffffff" : "#cbd5e1";
      g.beginPath();
      g.arc(389, -49, 5, 0, Math.PI * 2);
      g.fill();

      if (lampsOn) {
        g.save();
        g.globalCompositeOperation = "lighter";
        const beamReach = 240;
        const beam = g.createLinearGradient(397, -46, 397 + beamReach, -12);
        beam.addColorStop(0.0, "rgba(254, 252, 232, 0.24)");
        beam.addColorStop(1.0, "rgba(224, 242, 254, 0.0)");
        g.fillStyle = beam;
        g.beginPath();
        g.moveTo(397, -51);
        g.lineTo(397 + beamReach, -32);
        g.lineTo(397 + beamReach, 4);
        g.lineTo(397, -34);
        g.closePath();
        g.fill();
        g.restore();
      }

      g.fillStyle = car.braking ? "#ff2a2a" : lampsOn ? "#f43f5e" : "#991b1b";
      g.beginPath();
      g.roundRect(-397, -76, 11, 34, 4);
      g.fill();

      if (car.braking || lampsOn) {
        g.save();
        g.globalCompositeOperation = "lighter";
        g.fillStyle = car.braking ? "rgba(255, 42, 42, 0.45)" : "rgba(244, 63, 94, 0.22)";
        g.beginPath();
        g.arc(-395, -59, car.braking ? 18 : 11, 0, Math.PI * 2);
        g.fill();
        g.restore();
      }

      g.restore();
    } else if (m.type === "motorcycle") {
      // Pengendara motor NPC + motor matic/bebek
      g.fillStyle = "#1e293b";
      g.beginPath();
      g.moveTo(-10, -8);
      g.lineTo(-2, -18);
      g.lineTo(8, -14);
      g.lineTo(13, -7);
      g.closePath();
      g.fill();

      const mGrad = g.createLinearGradient(0, -18, 0, -5);
      mGrad.addColorStop(0, pal.top);
      mGrad.addColorStop(0.55, pal.mid);
      mGrad.addColorStop(1, pal.bot);
      g.fillStyle = mGrad;
      g.beginPath();
      g.moveTo(-13, -8);
      g.lineTo(-5, -13);
      g.lineTo(6, -13);
      g.lineTo(14, -9);
      g.lineTo(11, -6);
      g.lineTo(-11, -6);
      g.closePath();
      g.fill();
      g.strokeStyle = "#0f172a";
      g.lineWidth = 1.1;
      g.stroke();

      // Stang & spion
      g.strokeStyle = "#cbd5e1";
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(6, -13);
      g.lineTo(9, -20);
      g.stroke();

      // Kaki & badan pengendara
      g.strokeStyle = "#0f172a";
      g.lineWidth = 2.4;
      g.lineCap = "round";
      g.beginPath();
      g.moveTo(-2, -13);
      g.lineTo(2, -7);
      g.stroke();

      g.fillStyle = pal.jacket || "#0284c7";
      g.beginPath();
      g.roundRect(-7, -25, 10, 12, 3);
      g.fill();

      // Helm
      g.fillStyle = pal.helmet || "#f8fafc";
      g.beginPath();
      g.arc(-1, -29, 4.8, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = "#0f172a";
      g.fillRect(1.2, -30, 3.2, 2.2);

      // Lampu depan & belakang motor (serasi siang & malam)
      g.fillStyle = "#fef9c3";
      g.beginPath();
      g.arc(14, -10, 1.9, 0, Math.PI * 2);
      g.fill();

      if (lampsOn) {
        g.save();
        g.globalCompositeOperation = "lighter";
        const mBeam = g.createLinearGradient(14, -10, 66, -8);
        mBeam.addColorStop(0, "rgba(254, 249, 195, 0.58)");
        mBeam.addColorStop(1, "rgba(254, 249, 195, 0.0)");
        g.fillStyle = mBeam;
        g.beginPath();
        g.moveTo(14, -12);
        g.lineTo(66, -20);
        g.lineTo(66, -1);
        g.lineTo(14, -8.5);
        g.closePath();
        g.fill();
        g.restore();
      }

      g.fillStyle = car.braking ? "#ff2a2a" : lampsOn ? "#f43f5e" : "#b91c1c";
      g.beginPath();
      g.arc(-14, -11, 1.7, 0, Math.PI * 2);
      g.fill();

      if (car.braking || lampsOn) {
        g.save();
        g.globalCompositeOperation = "lighter";
        g.fillStyle = car.braking ? "rgba(255, 42, 42, 0.52)" : "rgba(244, 63, 94, 0.28)";
        g.beginPath();
        g.arc(-14, -11, car.braking ? 7.5 : 5, 0, Math.PI * 2);
        g.fill();
        g.restore();
      }
    } else if (m.type === "truck") {
      const archR = m.wheelR + 2.6;

      m.axles.forEach((ax) => {
        g.fillStyle = "#090d16";
        g.beginPath();
        g.arc(ax, -m.wheelR, archR, Math.PI * 0.94, Math.PI * 2.06, false);
        g.fill();
      });

      g.fillStyle = "#1e293b";
      g.fillRect(-115, -17, 226, 7);

      g.fillStyle = "#0f172a";
      g.fillRect(-97, -16, 3.5, 13);
      g.fillRect(-45, -16, 3, 12);

      g.fillStyle = "#475569";
      g.beginPath();
      g.roundRect(-26, -17, 36, 9.5, 2.5);
      g.fill();
      g.strokeStyle = "#0f172a";
      g.lineWidth = 1.1;
      g.stroke();
      g.fillStyle = "#0f172a";
      g.fillRect(-19, -17, 2, 9.5);
      g.fillRect(-2, -17, 2, 9.5);

      g.fillStyle = "#334155";
      g.beginPath();
      g.roundRect(16, -16, 18, 7, 3);
      g.fill();

      g.fillStyle = "#e2e8f0";
      g.fillRect(-36, -10.5, 92, 2.2);
      g.fillRect(-36, -7.2, 92, 2.0);

      const boxX = -118;
      const boxW = 162;
      const boxTop = -64;
      const boxBottom = -17;
      const boxH = boxBottom - boxTop;

      const boxGrad = g.createLinearGradient(0, boxTop, 0, boxBottom);
      boxGrad.addColorStop(0.0, pal.boxTop || "#ffffff");
      boxGrad.addColorStop(0.72, pal.boxBot || "#e2e8f0");
      boxGrad.addColorStop(1.0, "#94a3b8");

      g.fillStyle = boxGrad;
      g.beginPath();
      g.roundRect(boxX, boxTop, boxW, boxH, [3, 3, 2, 2]);
      g.fill();

      g.fillStyle = pal.stripe || "#0284c7";
      g.fillRect(boxX + 1, -38, boxW - 2, 5.5);
      g.fillStyle = "#facc15";
      g.fillRect(boxX + 1, -39.5, boxW - 2, 1.5);

      g.strokeStyle = "rgba(71, 85, 105, 0.32)";
      g.lineWidth = 1.1;
      for (let rx = boxX + 14; rx <= boxX + boxW - 12; rx += 14) {
        g.beginPath();
        g.moveTo(rx, boxTop + 3);
        g.lineTo(rx, boxBottom - 3);
        g.stroke();
      }

      for (let tx = boxX + 4; tx < boxX + boxW - 8; tx += 12) {
        g.fillStyle = (Math.abs(tx) / 12) % 2 === 0 ? "#ef4444" : "#f8fafc";
        g.fillRect(tx, boxBottom - 2.6, 6, 2.4);
      }

      g.strokeStyle = "#1e293b";
      g.lineWidth = 1.7;
      g.beginPath();
      g.roundRect(boxX, boxTop, boxW, boxH, [3, 3, 2, 2]);
      g.stroke();

      g.fillStyle = "#64748b";
      g.fillRect(boxX - 1.5, boxTop + 6, 2.5, 5);
      g.fillRect(boxX - 1.5, boxBottom - 11, 2.5, 5);

      g.fillStyle = "#0f172a";
      g.beginPath();
      g.roundRect(44.5, -62, 3.5, 44, 1);
      g.fill();

      const cabGrad = g.createLinearGradient(0, -62.5, 0, -7);
      cabGrad.addColorStop(0.0, pal.top);
      cabGrad.addColorStop(0.55, pal.mid);
      cabGrad.addColorStop(1.0, pal.bot);

      g.fillStyle = cabGrad;
      g.beginPath();
      g.moveTo(48, -11);
      g.lineTo(48, -58.5);
      g.quadraticCurveTo(48, -62.5, 53, -62.5);
      g.lineTo(106, -62.5);
      g.quadraticCurveTo(111.5, -62.0, 113.5, -54);
      g.lineTo(117.5, -31);
      g.lineTo(118, -15);
      g.lineTo(117, -8);
      g.lineTo(96.5, -8);
      g.arc(82, -m.wheelR, archR, 0, Math.PI, true);
      g.lineTo(48, -11);
      g.closePath();
      g.fill();

      g.strokeStyle = "#0f172a";
      g.lineWidth = 1.7;
      g.stroke();

      g.strokeStyle = "#0f172a";
      g.lineWidth = 2.6;
      g.beginPath();
      g.arc(82, -m.wheelR, archR, Math.PI, 0, false);
      g.stroke();

      g.fillStyle = "#0f172a";
      g.beginPath();
      g.moveTo(104, -62.5);
      g.lineTo(117, -60.5);
      g.lineTo(115.5, -55);
      g.lineTo(106, -56.5);
      g.closePath();
      g.fill();

      g.fillStyle = "#fbbf24";
      g.fillRect(108, -61.5, 4, 2);

      const glassGrad = g.createLinearGradient(0, -57, 0, -32);
      glassGrad.addColorStop(0, "#090d16");
      glassGrad.addColorStop(1, "#1e293b");

      g.fillStyle = glassGrad;
      g.beginPath();
      g.moveTo(109, -56);
      g.lineTo(112.5, -55);
      g.lineTo(116.5, -32);
      g.lineTo(111, -32);
      g.closePath();
      g.fill();

      g.fillStyle = "rgba(186, 230, 253, 0.28)";
      g.beginPath();
      g.moveTo(110.5, -55);
      g.lineTo(112.5, -54.5);
      g.lineTo(115.5, -33);
      g.lineTo(113.5, -33);
      g.closePath();
      g.fill();

      g.fillStyle = glassGrad;
      g.beginPath();
      g.moveTo(67, -56);
      g.lineTo(105, -56);
      g.lineTo(107, -31);
      g.lineTo(88, -31);
      g.lineTo(82, -35);
      g.lineTo(67, -35);
      g.closePath();
      g.fill();

      g.fillStyle = "rgba(186, 230, 253, 0.18)";
      g.beginPath();
      g.moveTo(86, -55.5);
      g.lineTo(95, -55.5);
      g.lineTo(91, -31.5);
      g.lineTo(82, -35);
      g.closePath();
      g.fill();

      g.fillStyle = "#1e293b";
      for (let vy = -53; vy <= -40; vy += 4) {
        g.fillRect(54, vy, 8, 2);
      }

      g.strokeStyle = "rgba(15, 23, 42, 0.65)";
      g.lineWidth = 1.2;
      g.beginPath();
      g.moveTo(64, -58);
      g.lineTo(106, -58);
      g.lineTo(109, -30);
      g.lineTo(101, -21);
      g.lineTo(64, -21);
      g.closePath();
      g.stroke();

      g.fillStyle = "#0f172a";
      g.fillRect(67.5, -29, 2.5, 6.5);
      g.strokeStyle = "#cbd5e1";
      g.lineWidth = 1.4;
      g.beginPath();
      g.moveTo(61, -46);
      g.lineTo(61, -26);
      g.stroke();

      g.fillStyle = "#0f172a";
      g.fillRect(97, -19.5, 9, 2.5);
      g.fillRect(99, -14.5, 9, 2.5);

      g.fillStyle = "#0f172a";
      g.beginPath();
      g.roundRect(111.5, -29, 5.5, 13, 1.5);
      g.fill();
      g.strokeStyle = "#64748b";
      g.lineWidth = 0.9;
      for (let gy = -26.5; gy <= -18.5; gy += 2.6) {
        g.beginPath();
        g.moveTo(112, gy);
        g.lineTo(116.5, gy);
        g.stroke();
      }

      g.fillStyle = "#1e293b";
      g.beginPath();
      g.roundRect(106, -15, 13.5, 7.5, 2);
      g.fill();
      g.strokeStyle = "#0f172a";
      g.lineWidth = 1.1;
      g.stroke();

      g.strokeStyle = "#0f172a";
      g.lineWidth = 1.6;
      g.beginPath();
      g.moveTo(107, -53);
      g.lineTo(122, -52);
      g.lineTo(122, -39);
      g.lineTo(109, -39);
      g.stroke();
      g.fillStyle = "#1e293b";
      g.beginPath();
      g.roundRect(119.5, -52.5, 4, 14, 1.5);
      g.fill();

      const hx = 117.5;
      g.fillStyle = "#fef9c3";
      g.beginPath();
      g.roundRect(hx - 2.5, -13.5, 4.5, 3.8, 1);
      g.fill();

      if (lampsOn) {
        g.save();
        g.globalCompositeOperation = "lighter";
        const beamLen = 128;
        const beam = g.createLinearGradient(hx, -11.5, hx + beamLen, -10);
        beam.addColorStop(0, "rgba(254, 249, 195, 0.64)");
        beam.addColorStop(1, "rgba(254, 249, 195, 0.0)");
        g.fillStyle = beam;
        g.beginPath();
        g.moveTo(hx, -14.5);
        g.lineTo(hx + beamLen, -30);
        g.lineTo(hx + beamLen, 3);
        g.lineTo(hx, -9.5);
        g.closePath();
        g.fill();

        // Marker LED samping box truk saat malam/hujan
        [-95, -40, 15].forEach((mx) => {
          g.fillStyle = "rgba(250, 204, 21, 0.78)";
          g.beginPath();
          g.arc(mx, -18, 2.2, 0, Math.PI * 2);
          g.fill();
        });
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
        g.fillStyle = car.braking ? "rgba(255, 42, 42, 0.56)" : "rgba(244, 63, 94, 0.30)";
        g.beginPath();
        g.arc(tx, -13, car.braking ? 13 : 8.5, 0, Math.PI * 2);
        g.fill();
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
        g.fillStyle = "#090d16";
        g.beginPath();
        g.arc(ax, -baseWheelR, baseWheelR + 1.8, Math.PI, 0, false);
        g.fill();
      });

      const bodyGrad = g.createLinearGradient(0, -34, 0, -5);
      bodyGrad.addColorStop(0, pal.top);
      bodyGrad.addColorStop(0.55, pal.mid);
      bodyGrad.addColorStop(1, pal.bot);

      if (m.type === "sedan") {
        g.fillStyle = bodyGrad;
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
        g.strokeStyle = "#0f172a";
        g.lineWidth = 1.2;
        g.stroke();

        g.fillStyle = "#0f172a";
        g.beginPath();
        g.moveTo(-29, -17);
        g.lineTo(-16, -24);
        g.lineTo(8, -24);
        g.lineTo(23, -17);
        g.closePath();
        g.fill();

        g.fillStyle = pal.mid;
        g.fillRect(-5, -24, 2.5, 7);
      } else if (m.type === "mpv") {
        g.fillStyle = bodyGrad;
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
        g.strokeStyle = "#0f172a";
        g.lineWidth = 1.2;
        g.stroke();

        g.fillStyle = "#0f172a";
        g.beginPath();
        g.moveTo(-43, -19);
        g.lineTo(-39, -27);
        g.lineTo(12, -27);
        g.lineTo(27, -18);
        g.closePath();
        g.fill();

        g.fillStyle = pal.mid;
        g.fillRect(-23, -27, 2.5, 8.5);
        g.fillRect(-3, -27, 2.5, 8.5);
      } else {
        g.fillStyle = bodyGrad;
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
        g.strokeStyle = "#0f172a";
        g.lineWidth = 1.2;
        g.stroke();

        g.strokeStyle = "#cbd5e1";
        g.lineWidth = 1.5;
        g.beginPath();
        g.moveTo(-40, -32.5);
        g.lineTo(11, -32.5);
        g.stroke();

        g.fillStyle = "#0f172a";
        g.beginPath();
        g.moveTo(-44, -20);
        g.lineTo(-40, -29);
        g.lineTo(13, -29);
        g.lineTo(27, -19);
        g.closePath();
        g.fill();

        g.fillStyle = pal.mid;
        g.fillRect(-24, -29, 3, 9.5);
        g.fillRect(-3, -29, 3, 9.5);
      }

      const hx = baseHalfLen - 2;
      g.fillStyle = "#fef9c3";
      g.beginPath();
      g.ellipse(hx, -11.5, 2.2, 1.8, 0, 0, Math.PI * 2);
      g.fill();

      if (lampsOn) {
        g.save();
        g.globalCompositeOperation = "lighter";
        const beamLen = 92;
        const beam = g.createLinearGradient(hx, -11.5, hx + beamLen, -10);
        beam.addColorStop(0, "rgba(254, 249, 195, 0.60)");
        beam.addColorStop(1, "rgba(254, 249, 195, 0.0)");
        g.fillStyle = beam;
        g.beginPath();
        g.moveTo(hx, -13.5);
        g.lineTo(hx + beamLen, -26);
        g.lineTo(hx + beamLen, 0);
        g.lineTo(hx, -9.5);
        g.closePath();
        g.fill();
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
        g.fillStyle = car.braking ? "rgba(255, 42, 42, 0.52)" : "rgba(244, 63, 94, 0.28)";
        g.beginPath();
        g.arc(tx, -12, car.braking ? 10 : 6.5, 0, Math.PI * 2);
        g.fill();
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
    { top: [21, 128, 61], body: [5, 46, 22] },
    { top: [77, 124, 15], body: [54, 83, 20] },
    { top: [71, 85, 105], body: [30, 41, 59] },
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
    ctx.strokeStyle = "#facc15";
    ctx.lineWidth = 2.2;
    ctx.setLineDash([10, 7]);
    ctx.strokeRect(-145, -10, 290, 22);
    ctx.setLineDash([]);
    ctx.fillStyle = "rgba(250, 204, 21, 0.35)";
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
      const gGlow = ctx.createRadialGradient(0, -45, 8, 0, -25, 140);
      gGlow.addColorStop(0, "rgba(254, 240, 138, 0.42)");
      gGlow.addColorStop(1, "rgba(254, 240, 138, 0.0)");
      ctx.fillStyle = gGlow;
      ctx.beginPath();
      ctx.arc(0, -35, 140, 0, Math.PI * 2);
      ctx.fill();
    }

    // Lantai garasi & bangunan utama
    ctx.fillStyle = "#475569";
    ctx.fillRect(-135, -6, 270, 8);

    ctx.fillStyle = "#1e293b";
    ctx.fillRect(-118, -74, 236, 68);
    ctx.strokeStyle = "#94a3b8";
    ctx.lineWidth = 2;
    ctx.strokeRect(-118, -74, 236, 68);

    // Atap kanopi merah BMS Trans
    ctx.fillStyle = "#b91c1c";
    ctx.beginPath();
    ctx.moveTo(-132, -74);
    ctx.lineTo(0, -96);
    ctx.lineTo(132, -74);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "#facc15";
    ctx.lineWidth = 2;
    ctx.stroke();

    // Papan nama Garasi Pekuncen
    ctx.fillStyle = "#0f172a";
    ctx.beginPath();
    ctx.roundRect(-104, -68, 208, 20, 5);
    ctx.fill();
    ctx.strokeStyle = "#facc15";
    ctx.lineWidth = 1.4;
    ctx.stroke();

    ctx.fillStyle = "#facc15";
    ctx.font = "600 8.5px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("GARASI BMS TRANS • PEKUNCEN", 0, -58);

    // Pintu workshop & jendela samping
    ctx.fillStyle = "#334155";
    ctx.fillRect(-88, -40, 68, 34);
    for (let py = -35; py <= -12; py += 7) {
      ctx.fillStyle = "#64748b";
      ctx.fillRect(-85, py, 62, 4);
    }

    ctx.fillStyle = lampsOn ? "#fde047" : "#bae6fd";
    ctx.fillRect(-4, -38, 36, 18);
    ctx.fillRect(44, -38, 48, 28);

    ctx.restore();
  }

  function drawSidewalkPedestrians(camX, viewW) {
    const step = 460;
    const firstSlot = Math.floor((camX - 240) / step);
    const lastSlot = Math.ceil((camX + viewW + 240) / step);
    const shirtPalette = ["#38bdf8", "#f43f5e", "#a855f7", "#10b981", "#f59e0b", "#fb7185"];

    for (let slot = firstSlot; slot <= lastSlot; slot++) {
      const seedA = hashSeed(slot * 17 + 5);
      if (seedA < 0.22) continue;

      const baseX = slot * step + 110 + hashSeed(slot * 29 + 11) * 180;
      const walkDir = hashSeed(slot * 37 + 3) < 0.5 ? 1 : -1;
      const walkSpan = 75;
      const px = baseX + Math.sin(simTime * (0.65 + hashSeed(slot * 13 + 7) * 0.45) + slot) * walkSpan;
      if (px < camX - 80 || px > camX + viewW + 80) continue;

      // Posisi trotoar atas/kiri (-66)
      const roadInfo = getRoadAtX(px, -66);
      const colorIdx = Math.abs(slot) % shirtPalette.length;
      const stride = Math.sin(simTime * 8.5 + slot * 1.7) * 2.8;

      ctx.save();
      ctx.translate(px, roadInfo.y);
      ctx.rotate(roadInfo.angle);
      if (walkDir === -1) ctx.scale(-1, 1);

      ctx.fillStyle = "rgba(15, 23, 42, 0.35)";
      ctx.beginPath();
      ctx.ellipse(0, -1, 5.5, 2.2, 0, 0, Math.PI * 2);
      ctx.fill();

      // Kaki berjalan di trotoar
      ctx.strokeStyle = "#1e293b";
      ctx.lineWidth = 2.3;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(-1, -12);
      ctx.lineTo(-1 + stride, -2);
      ctx.moveTo(1, -12);
      ctx.lineTo(1 - stride, -2);
      ctx.stroke();

      // Baju & lengan
      ctx.fillStyle = shirtPalette[colorIdx];
      ctx.beginPath();
      ctx.roundRect(-4.2, -23, 8.4, 12, 2.5);
      ctx.fill();

      ctx.strokeStyle = shirtPalette[colorIdx];
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(0, -20);
      ctx.lineTo(0 - stride * 0.7, -13);
      ctx.stroke();

      // Kepala
      ctx.fillStyle = "#fde68a";
      ctx.beginPath();
      ctx.arc(0.5, -27, 3.6, 0, Math.PI * 2);
      ctx.fill();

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

      // 1. Garis Berhenti Putih Tebal (Stop Line)
      ctx.fillStyle = "#f8fafc";
      ctx.fillRect(-62, -48, 6, 34);
      ctx.fillRect(56, 2, 6, 36);

      // 2. Zebra Cross
      const stripeW = 54;
      const stripeH = 7;
      for (let sy = -45; sy <= 33; sy += 13) {
        ctx.fillStyle = "rgba(248, 250, 252, 0.88)";
        ctx.fillRect(-stripeW / 2, sy, stripeW, stripeH);
      }

      // 3. Pejalan Kaki Menyeberang saat Lampu Merah
      if (tl.state === "RED") {
        const redProgress = Math.min(1, (tl.cycleT - 13.5) / 9.5);
        const pedY = -52 + Math.sin(redProgress * Math.PI) * 86;
        const pedX = -8 + Math.sin(simTime * 5) * 2;

        ctx.fillStyle = "rgba(15, 23, 42, 0.4)";
        ctx.beginPath();
        ctx.ellipse(pedX, pedY, 6, 2.5, 0, 0, Math.PI * 2);
        ctx.fill();

        const legSwing = Math.sin(simTime * 11) * 3;
        ctx.fillStyle = "#1e293b";
        ctx.fillRect(pedX - 3, pedY - 11 + legSwing * 0.4, 2.5, 11);
        ctx.fillRect(pedX + 0.5, pedY - 11 - legSwing * 0.4, 2.5, 11);

        ctx.fillStyle = "#f97316";
        ctx.beginPath();
        ctx.roundRect(pedX - 4.5, pedY - 23, 9, 13, 2.5);
        ctx.fill();

        ctx.fillStyle = "#fde68a";
        ctx.beginPath();
        ctx.arc(pedX, pedY - 27, 3.8, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();

      // 4. Tiang & Box Lampu Merah
      const poleRoad = getRoadAtX(tl.x - 52, -66);
      ctx.save();
      ctx.translate(tl.x - 52, poleRoad.y);
      ctx.rotate(poleRoad.angle * 0.3);

      ctx.strokeStyle = "#cbd5e1";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, -86);
      ctx.lineTo(28, -86);
      ctx.stroke();

      ctx.fillStyle = "#0f172a";
      ctx.beginPath();
      ctx.roundRect(14, -92, 16, 40, 4);
      ctx.fill();
      ctx.strokeStyle = "#475569";
      ctx.lineWidth = 1.5;
      ctx.stroke();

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
          ctx.fillStyle = l.glow;
          ctx.beginPath();
          ctx.arc(22, l.y, lampsOn ? 14 : 10, 0, Math.PI * 2);
          ctx.fill();
        }
      });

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
      const modTl = (((px - FIRST_TRAFFIC_LIGHT_X) % TRAFFIC_LIGHT_INTERVAL) + TRAFFIC_LIGHT_INTERVAL) % TRAFFIC_LIGHT_INTERVAL;
      if (modTl < 160 || modTl > TRAFFIC_LIGHT_INTERVAL - 160) continue;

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
        const scale = 0.9 + r1 * 0.35;
        ctx.scale(scale, scale);
        ctx.fillStyle = "#451a03";
        ctx.fillRect(-4, -22, 8, 22);

        ctx.fillStyle = "#14532d";
        ctx.beginPath();
        ctx.moveTo(0, -68);
        ctx.lineTo(22, -24);
        ctx.lineTo(-22, -24);
        ctx.closePath();
        ctx.fill();

        ctx.fillStyle = "#16a34a";
        ctx.beginPath();
        ctx.moveTo(0, -86);
        ctx.lineTo(17, -46);
        ctx.lineTo(-17, -46);
        ctx.closePath();
        ctx.fill();
      } else if (zone === 1) {
        if (r1 < 0.62) {
          const isWarung = r2 > 0.55;
          const hw = isWarung ? 86 : 96;
          const hh = 42;
          ctx.fillStyle = isWarung ? "#fef3c7" : "#f8fafc";
          ctx.fillRect(-hw / 2, -hh, hw, hh);
          ctx.strokeStyle = "#94a3b8";
          ctx.lineWidth = 1.2;
          ctx.strokeRect(-hw / 2, -hh, hw, hh);

          ctx.fillStyle = isWarung ? "#0284c7" : "#9a3412";
          ctx.beginPath();
          ctx.moveTo(-hw / 2 - 8, -hh);
          ctx.lineTo(0, -hh - 22);
          ctx.lineTo(hw / 2 + 8, -hh);
          ctx.closePath();
          ctx.fill();

          ctx.fillStyle = "#78350f";
          ctx.fillRect(-8, -26, 16, 26);
          ctx.fillStyle = lampsOn ? "#fde047" : "#fef08a";
          ctx.fillRect(-hw / 2 + 12, -30, 14, 13);
          ctx.fillRect(hw / 2 - 26, -30, 14, 13);

          if (isWarung) {
            ctx.fillStyle = "#ef4444";
            ctx.fillRect(-hw / 2 - 4, -24, hw + 8, 6);
          }
        } else {
          ctx.strokeStyle = "#a16207";
          ctx.lineWidth = 2;
          ctx.strokeRect(-44, -12, 88, 12);
          ctx.fillStyle = "#78350f";
          ctx.fillRect(-4, -36, 8, 36);
          ctx.fillStyle = "#15803d";
          ctx.beginPath();
          ctx.arc(0, -48, 24, 0, Math.PI * 2);
          ctx.arc(-16, -40, 17, 0, Math.PI * 2);
          ctx.arc(16, -40, 17, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        if (r1 < 0.72) {
          const rw = 104;
          const rh = r2 > 0.5 ? 76 : 58;
          ctx.fillStyle = r2 > 0.5 ? "#334155" : "#475569";
          ctx.fillRect(-rw / 2, -rh, rw, rh);
          ctx.strokeStyle = "#1e293b";
          ctx.lineWidth = 1.5;
          ctx.strokeRect(-rw / 2, -rh, rw, rh);

          ctx.fillStyle = r2 > 0.5 ? "#0284c7" : "#eab308";
          ctx.fillRect(-rw / 2 + 4, -28, rw - 8, 9);

          ctx.fillStyle = lampsOn ? "#fef08a" : "#bae6fd";
          ctx.fillRect(-rw / 2 + 10, -17, rw - 20, 17);
          if (rh > 65) {
            ctx.fillStyle = lampsOn ? "#fde047" : "#fef08a";
            for (let wx = -rw / 2 + 14; wx <= rw / 2 - 26; wx += 26) {
              ctx.fillRect(wx, -rh + 14, 14, 14);
            }
          }
        }
        const lx = 68;
        ctx.strokeStyle = "#cbd5e1";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(lx, 0);
        ctx.lineTo(lx, -78);
        ctx.lineTo(lx - 14, -84);
        ctx.stroke();

        ctx.fillStyle = lampsOn ? "#fef08a" : "#94a3b8";
        ctx.beginPath();
        ctx.arc(lx - 15, -83, 3.8, 0, Math.PI * 2);
        ctx.fill();

        if (lampsOn) {
          const pjuGlow = ctx.createRadialGradient(lx - 15, -83, 2, lx - 15, -30, 85);
          pjuGlow.addColorStop(0, "rgba(254, 240, 138, 0.42)");
          pjuGlow.addColorStop(1, "rgba(254, 240, 138, 0.0)");
          ctx.fillStyle = pjuGlow;
          ctx.beginPath();
          ctx.arc(lx - 15, -55, 85, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      ctx.restore();
    }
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
      ctx.lineWidth = 2.5;
      ctx.setLineDash([12, 8]);
      ctx.strokeRect(-72, -8, 144, 20);
      ctx.setLineDash([]);

      ctx.fillStyle = "rgba(250, 204, 21, 0.26)";
      ctx.font = "600 9px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("AREA HALTE BUS", 0, 2);
      ctx.restore();

      const shelterRoad = getRoadAtX(stop.x, -66);
      ctx.save();
      ctx.translate(stop.x, shelterRoad.y);
      ctx.rotate(shelterRoad.angle);

      if (lampsOn) {
        const stopGlow = ctx.createRadialGradient(0, -35, 5, 0, -20, 95);
        stopGlow.addColorStop(0, "rgba(186, 230, 253, 0.45)");
        stopGlow.addColorStop(1, "rgba(186, 230, 253, 0.0)");
        ctx.fillStyle = stopGlow;
        ctx.beginPath();
        ctx.arc(0, -25, 95, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.fillStyle = "#cbd5e1";
      ctx.fillRect(-66, -5, 132, 5);

      ctx.fillStyle = "rgba(15, 23, 42, 0.76)";
      ctx.fillRect(-52, -46, 104, 41);

      ctx.fillStyle = "#e2e8f0";
      ctx.fillRect(-54, -48, 5, 43);
      ctx.fillRect(49, -48, 5, 43);

      ctx.fillStyle = "#f59e0b";
      ctx.fillRect(-42, -16, 84, 4);
      ctx.fillStyle = "#475569";
      ctx.fillRect(-38, -12, 4, 7);
      ctx.fillRect(34, -12, 4, 7);

      ctx.fillStyle = "#0284c7";
      ctx.beginPath();
      ctx.roundRect(-62, -55, 124, 9, [6, 6, 2, 2]);
      ctx.fill();
      ctx.fillStyle = "#facc15";
      ctx.fillRect(-60, -48, 120, 2.5);

      ctx.fillStyle = "#0f172a";
      ctx.fillRect(-34, -53, 68, 6);
      ctx.fillStyle = "#f8fafc";
      ctx.font = "600 5.2px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(stop.name.toUpperCase(), 0, -50);

      ctx.fillStyle = "#94a3b8";
      ctx.fillRect(72, -58, 3, 58);
      ctx.fillStyle = "#2563eb";
      ctx.beginPath();
      ctx.roundRect(62, -62, 23, 15, 3);
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.font = "600 6.5px system-ui, sans-serif";
      ctx.fillText("HALTE", 73.5, -54.5);

      if (!stop.served) {
        const shirtColors = ["#38bdf8", "#f43f5e", "#a855f7", "#10b981", "#f59e0b"];
        const drawCount = Math.min(5, stop.waitCount);
        for (let p = 0; p < drawCount; p++) {
          const px = -34 + p * 17;
          const waveArm = Math.abs(bus.x - stop.x) < 340 ? Math.sin(simTime * 10 + p) * 3 : 0;

          ctx.fillStyle = "#1e293b";
          ctx.fillRect(px - 3, -15, 2.5, 10);
          ctx.fillRect(px + 0.5, -15, 2.5, 10);

          ctx.fillStyle = shirtColors[p % shirtColors.length];
          ctx.beginPath();
          ctx.roundRect(px - 4.5, -27, 9, 13, 2.5);
          ctx.fill();

          ctx.strokeStyle = shirtColors[p % shirtColors.length];
          ctx.lineWidth = 2.5;
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(px + 4, -24);
          ctx.lineTo(px + 8, -28 + waveArm);
          ctx.stroke();

          ctx.fillStyle = "#fde68a";
          ctx.beginPath();
          ctx.arc(px, -31, 3.8, 0, Math.PI * 2);
          ctx.fill();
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
              "rgba(2, 132, 199, 0.94)"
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
            "rgba(2, 132, 199, 0.94)"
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
    const step = 80;
    const startX = Math.floor((camX - 240) / step) * step;
    const endX = Math.ceil((camX + viewW + 240) / step) * step;
    const deepBottomOffset = viewH + 900;

    for (let x = startX; x < endX; x += step) {
      const x2 = x + step;
      const y1 = getTerrainY(x);
      const y2 = getTerrainY(x2);
      const biome = getBiomeColors(x + step * 0.5);

      ctx.fillStyle = biome.shoulderTop;
      ctx.beginPath();
      ctx.moveTo(x, y1 - 92);
      ctx.lineTo(x2 + 0.6, y2 - 92);
      ctx.lineTo(x2 + 0.6, y2 - 63);
      ctx.lineTo(x, y1 - 63);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = "#f8fafc";
      ctx.beginPath();
      ctx.moveTo(x, y1 - 65);
      ctx.lineTo(x2 + 0.6, y2 - 65);
      ctx.lineTo(x2 + 0.6, y2 - 60);
      ctx.lineTo(x, y1 - 60);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = weatherRainIntensity > 0.4 ? "#141d2e" : "#1e293b";
      ctx.beginPath();
      ctx.moveTo(x, y1 - 61);
      ctx.lineTo(x2 + 0.6, y2 - 61);
      ctx.lineTo(x2 + 0.6, y2 + 39);
      ctx.lineTo(x, y1 + 39);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = "#0f172a";
      ctx.beginPath();
      ctx.moveTo(x, y1 + 38);
      ctx.lineTo(x2 + 0.6, y2 + 38);
      ctx.lineTo(x2 + 0.6, y2 + 47);
      ctx.lineTo(x, y1 + 47);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = "#e2e8f0";
      ctx.beginPath();
      ctx.moveTo(x, y1 + 47);
      ctx.lineTo(x2 + 0.6, y2 + 47);
      ctx.lineTo(x2 + 0.6, y2 + 51);
      ctx.lineTo(x, y1 + 51);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = biome.shoulderBody;
      ctx.beginPath();
      ctx.moveTo(x, y1 + 50);
      ctx.lineTo(x2 + 0.6, y2 + 50);
      ctx.lineTo(x2 + 0.6, y2 + deepBottomOffset);
      ctx.lineTo(x, y1 + deepBottomOffset);
      ctx.closePath();
      ctx.fill();
    }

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
      ctx.beginPath();
      ctx.roundRect(-dashLen * 0.5, -2.5, dashLen, 5, 2.5);
      ctx.fill();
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
    drawBusStopsAndPassengers(camX, viewW, lampsOn);
  }

  // =========================================================================
  // 7. SMART NPC TRAFFIC & OVERTAKING SYSTEM (RESPECTING RED LIGHTS)
  // =========================================================================
  const bus = {
    x: START_X,
    y: 67,
    angle: 0,
    pitch: 0,
    rearAngle: 0,
    frontAngle: 0,
    halfLen: 118,
  };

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
    const safeW = viewW || 800;
    const activeRadius = Math.max(1600, safeW * 1.85);
    const maxPerDir = getMaxCarsPerDirection();

    const leftCount = npcCars.filter((c) => c.dir === 1).length;
    const rightCount = npcCars.filter((c) => c.dir === -1).length;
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
    shifterTargetSlot = 1;
    shifterPos = 1.0;
    shifterVel = 0.0;
    N = true;
    R_D = false;

    money = 150000;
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
    resetBusStops();
    initTraffic(START_X);

    activeModal = null;
    gameState = "PLAYING";
    if (settings.bgmEnabled) sfx.setBgmEnabled(true);
    showToast("Selamat bertugas! Nyalakan mesin (tombol Power) untuk mulai.", 3.4, "rgba(2, 132, 199, 0.94)");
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
    shifterTargetSlot = 1;
    shifterPos = 1.0;
    shifterVel = 0.0;
    N = true;
    R_D = false;

    bus.x = typeof data.busX === "number" ? data.busX : START_X;
    money = typeof data.money === "number" ? data.money : 150000;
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
  // 9. CONTROLS & PHYSICS-BASED GEARBOX SHIFTER LOGIC (D - N - R)
  // =========================================================================
  function setGearSlot(slot) {
    const clamped = Math.max(0, Math.min(2, Math.round(slot)));
    if (shifterTargetSlot !== clamped) {
      shifterTargetSlot = clamped;
      sfx.playGearShiftClick();
    }
    if (clamped === 0) {
      N = false;
      R_D = true;
    } else if (clamped === 1) {
      N = true;
      R_D = false;
    } else {
      N = false;
      R_D = false;
    }
  }

  function toggleEngineSS() {
    sfx.ensureContext();
    clearTimeout(startTimer);
    if (ss) {
      ss = false;
      sfx.playEngineStart(0.85);
      sfx.startEngineStartingLoop(0.65);
      startTimer = setTimeout(() => {
        sfx.stopEngineStartingLoop();
        setGearSlot(1);
      }, 250);
    } else {
      ss = true;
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
    } else if (btnId === "set_orientation") {
      const order = ["AUTO", "LANDSCAPE", "PORTRAIT"];
      const next = order[(order.indexOf(settings.orientationMode) + 1) % order.length];
      settings.orientationMode = next;
      saveSettings();
      applyOrientationSetting(true);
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
        showToast(`Waktu diatur: ${labels[next]}`, 2.0, "rgba(255, 255, 255, 0.85)");
      }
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
      if (horn) setHornUp();
      return;
    }
    let gasHeld = false;
    let remHeld = false;
    let hornHeld = false;
    for (const [pid, pt] of activePointers.entries()) {
      if (pid === shifterPointerId) continue;
      if (pointInRect(pt.x, pt.y, hitboxes.gas)) gasHeld = true;
      if (pointInRect(pt.x, pt.y, hitboxes.rem)) remHeld = true;
      if (pointInRect(pt.x, pt.y, hitboxes.horn)) hornHeld = true;
    }
    gasPressed = gasHeld;
    remPressed = remHeld;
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
      shifterDragStartY = pt.y;
      shifterDragStartPos = shifterPos;
      shifterMoved = false;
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
      const dy = pt.y - shifterDragStartY;
      if (Math.abs(dy) > 5) shifterMoved = true;

      const trackTravel = Math.max(26, hitboxes.shifter.h - 32);
      const rawPos = shifterDragStartPos + (dy / trackTravel) * 2.0;
      const clampedRaw = Math.max(0, Math.min(2, rawPos));

      const nearestSlot = Math.round(clampedRaw);
      const distToNotch = clampedRaw - nearestSlot;
      shifterPos = Math.max(0, Math.min(2, clampedRaw - distToNotch * 0.22));
      shifterVel = 0;

      if (shifterPos < 0.42 && shifterTargetSlot !== 0) {
        setGearSlot(0);
      } else if (shifterPos > 0.58 && shifterPos < 1.42 && shifterTargetSlot !== 1) {
        setGearSlot(1);
      } else if (shifterPos > 1.58 && shifterTargetSlot !== 2) {
        setGearSlot(2);
      }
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

    const pt = getPointerPos(e);
    if (e.pointerId === shifterPointerId) {
      if (hitboxes.shifter) {
        if (!shifterMoved) {
          const relY = pt.y - hitboxes.shifter.y;
          const third = hitboxes.shifter.h / 3;
          const tappedSlot = relY < third ? 0 : relY < third * 2 ? 1 : 2;
          setGearSlot(tappedSlot);
        } else {
          const snappedSlot = Math.round(Math.max(0, Math.min(2, shifterPos)));
          setGearSlot(snappedSlot);
        }
      }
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
    if (e.code === "Space") setHornDown();
    if (e.code === "KeyE") toggleEngineSS();
    if (e.code === "KeyN") setGearSlot(1);
    if (e.code === "ArrowUp") setGearSlot(shifterTargetSlot - 1);
    if (e.code === "ArrowDown") setGearSlot(shifterTargetSlot + 1);
    if (e.code === "KeyG") setGearSlot((shifterTargetSlot + 1) % 3);
    if (e.code === "KeyO" || e.code === "KeyP") toggleDoor();
  });
  window.addEventListener("keyup", (e) => {
    if (e.code === "ArrowRight" || e.code === "KeyD") gasPressed = false;
    if (e.code === "ArrowLeft" || e.code === "KeyA") remPressed = false;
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

    const targetDoor = doorOpen ? 1.0 : 0.0;
    const doorLerp = 1 - Math.pow(1 - 0.14, stepScale);
    doorProgress += (targetDoor - doorProgress) * doorLerp;
    if (Math.abs(targetDoor - doorProgress) < 0.004) doorProgress = targetDoor;

    updateWeatherAndTime(dt, stepScale);

    if (!shifterDragging) {
      const stiffness = 0.28 * stepScale;
      const damping = Math.pow(0.62, stepScale);
      const force = (shifterTargetSlot - shifterPos) * stiffness;
      shifterVel = (shifterVel + force) * damping;
      shifterPos += shifterVel * stepScale;
      if (Math.abs(shifterTargetSlot - shifterPos) < 0.002 && Math.abs(shifterVel) < 0.002) {
        shifterPos = shifterTargetSlot;
        shifterVel = 0;
      }
    }

    let targetPitch = 0;

    if (!ss && gasPressed) {
      if (N) {
        if (n < 2) n = Math.min(2, n + 0.05 * stepScale);
      } else if (R_D) {
        if (speed < MAX_SPEED_KMH) {
          let accel = 0.13;
          if (speed >= 50) accel = 0.022;
          else if (speed >= 38) accel = 0.055;
          speed = Math.min(MAX_SPEED_KMH, speed + accel * stepScale);
        }
        targetPitch = -0.014;
      } else {
        if (speed > -MAX_REV_SPEED_KMH) {
          speed = Math.max(-MAX_REV_SPEED_KMH, speed - 0.09 * stepScale);
        }
        targetPitch = 0.014;
      }
    } else {
      if (n > 0) n = Math.max(0, n - 0.08 * stepScale);
      const drag = (Math.abs(speed) > 46 ? 0.055 : 0.032) * stepScale;
      if (speed > 0) speed = Math.max(0, speed - drag);
      else if (speed < 0) speed = Math.min(0, speed + drag);
    }

    if (remPressed) {
      const brakePower = (weatherRainIntensity > 0.4 ? 0.34 : 0.42) * stepScale;
      if (speed > 0) {
        speed = Math.max(0, speed - brakePower);
        targetPitch = 0.022;
      } else if (speed < 0) {
        speed = Math.min(0, speed + brakePower);
        targetPitch = -0.022;
      }
    }

    speed = Math.max(-MAX_REV_SPEED_KMH, Math.min(MAX_SPEED_KMH, speed));
    jarum = N ? (n / 2) * SPEEDO_DISPLAY_MAX : Math.abs(speed);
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
    const isPortrait = h > w;
    const pad = isPortrait ? Math.max(12, Math.round(w * 0.035)) : Math.max(18, Math.round(w * 0.025));
    const bottomPad = isPortrait ? Math.max(16, Math.round(h * 0.022)) : Math.max(14, Math.round(h * 0.032));

    const pedalW = isPortrait
      ? Math.round(Math.min(54, Math.max(42, w * 0.125)))
      : Math.round(Math.min(56, Math.max(44, h * 0.135)));
    const pedalH = Math.round(pedalW * 1.66);

    const btnSize = isPortrait
      ? Math.round(Math.min(40, Math.max(34, w * 0.095)))
      : Math.round(Math.min(42, Math.max(34, h * 0.102)));

    const shifterW = isPortrait
      ? Math.round(Math.min(46, Math.max(38, w * 0.108)))
      : Math.round(Math.min(50, Math.max(40, h * 0.12)));

    const gap = isPortrait ? 7 : 10;

    // 1. Kiri Bawah: Pedal REM + Tombol Klakson tepat di atas REM
    const rem = { x: pad, y: h - bottomPad - pedalH, w: pedalW, h: pedalH };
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

    // 3. Area Kosong Bawah: Speedometer Kecil + Persneling
    const innerLeft = rem.x + rem.w + gap;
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

    const spmMaxW = Math.max(76, shifter.x - gap - innerLeft);
    const spmTargetW = isPortrait
      ? Math.min(106, spmMaxW)
      : Math.min(126, spmMaxW);
    const spmW = Math.round(spmTargetW);
    const spmH = Math.round(spmW * 0.48);

    const midSpaceLeft = innerLeft;
    const midSpaceRight = shifter.x - gap;
    const spmX = midSpaceLeft + Math.max(0, (midSpaceRight - midSpaceLeft - spmW) / 2);
    const spmY = h - bottomPad - spmH;

    const spm = { x: spmX, y: spmY, w: spmW, h: spmH };

    // 4. Tombol Pengaturan Day-Night Cycle & Tombol Menu/Pause di ujung kanan HUD atas
    const menuBtn = { x: w - 12 - 40, y: 12, w: 40, h: 46 };
    const timeBtn = { x: menuBtn.x - 42, y: 12, w: 42, h: 46 };

    return { isPortrait, rem, horn: hornBtn, gas, shifter, door: doorBtn, spm, ss: ssBtn, timeBtn, menuBtn };
  }

  // =========================================================================
  // 12. VECTOR HUD DRAWING HELPERS (MODE TERANG TRANSPARAN / FROSTED LIGHT)
  // =========================================================================
  function drawVectorPedal(rect, label, pressed, accentColor) {
    ctx.save();
    const pressOffset = pressed ? 3 : 0;
    ctx.translate(rect.x, rect.y + pressOffset);

    ctx.fillStyle = "rgba(15, 23, 42, 0.14)";
    ctx.beginPath();
    ctx.roundRect(1, 3 - pressOffset * 0.5, rect.w, rect.h, 12);
    ctx.fill();

    ctx.fillStyle = pressed ? "rgba(255, 255, 255, 0.88)" : "rgba(255, 255, 255, 0.58)";
    ctx.beginPath();
    ctx.roundRect(0, 0, rect.w, rect.h, 12);
    ctx.fill();

    ctx.lineWidth = 1.6;
    ctx.strokeStyle = pressed ? accentColor : "rgba(255, 255, 255, 0.78)";
    ctx.stroke();

    ctx.fillStyle = pressed ? accentColor : "rgba(51, 65, 85, 0.42)";
    const barW = rect.w * 0.54;
    const barX = (rect.w - barW) / 2;
    for (let y = 14; y < rect.h - 24; y += 11) {
      ctx.beginPath();
      ctx.roundRect(barX, y, barW, 3.5, 2);
      ctx.fill();
    }

    ctx.fillStyle = pressed ? accentColor : "#0f172a";
    ctx.font = "600 9.5px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText(label, rect.w / 2, rect.h - 6);

    ctx.restore();
  }

  function drawVectorButton(rect, active, bgColor, borderColor, drawContentFn) {
    ctx.save();
    ctx.translate(rect.x, rect.y + (active ? 1.5 : 0));

    ctx.fillStyle = "rgba(15, 23, 42, 0.14)";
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

  function drawPhysicsGearbox(rect) {
    ctx.save();
    ctx.translate(rect.x, rect.y);

    ctx.fillStyle = "rgba(15, 23, 42, 0.14)";
    ctx.beginPath();
    ctx.roundRect(1, 3, rect.w, rect.h, 12);
    ctx.fill();

    const boxGrad = ctx.createLinearGradient(0, 0, rect.w, rect.h);
    boxGrad.addColorStop(0, "rgba(255, 255, 255, 0.66)");
    boxGrad.addColorStop(1, "rgba(241, 245, 249, 0.56)");
    ctx.fillStyle = boxGrad;
    ctx.beginPath();
    ctx.roundRect(0, 0, rect.w, rect.h, 12);
    ctx.fill();

    const activeAccent =
      shifterTargetSlot === 0 ? "#059669" : shifterTargetSlot === 1 ? "#d97706" : "#dc2626";
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = shifterDragging ? activeAccent : "rgba(255, 255, 255, 0.80)";
    ctx.stroke();

    const topY = 16;
    const botY = rect.h - 16;
    const midY = (topY + botY) * 0.5;
    const trackX = rect.w * 0.34;

    ctx.fillStyle = "rgba(15, 23, 42, 0.18)";
    ctx.beginPath();
    ctx.roundRect(trackX - 3.5, topY - 4, 7, botY - topY + 8, 3.5);
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.65)";
    ctx.lineWidth = 1;
    ctx.stroke();

    const gears = [
      { label: "D", color: "#059669", y: topY },
      { label: "N", color: "#d97706", y: midY },
      { label: "R", color: "#dc2626", y: botY },
    ];

    gears.forEach((gItem, idx) => {
      const isSelected = shifterTargetSlot === idx;
      ctx.fillStyle = isSelected ? gItem.color : "rgba(100, 116, 139, 0.45)";
      ctx.beginPath();
      ctx.roundRect(trackX - 6, gItem.y - 1.8, 12, 3.6, 1.8);
      ctx.fill();

      ctx.fillStyle = isSelected ? gItem.color : "#475569";
      ctx.font = isSelected
        ? "600 11px system-ui, -apple-system, sans-serif"
        : "500 10px system-ui, -apple-system, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(gItem.label, rect.w * 0.72, gItem.y + 0.5);
    });

    const normPos = Math.max(0, Math.min(2, shifterPos)) / 2;
    const knobY = topY + normPos * (botY - topY);
    const knobR = Math.min(9.5, rect.w * 0.21);

    ctx.fillStyle = "rgba(15, 23, 42, 0.22)";
    ctx.beginPath();
    ctx.arc(trackX + 1, knobY + 2, knobR, 0, Math.PI * 2);
    ctx.fill();

    const knobGrad = ctx.createRadialGradient(
      trackX - knobR * 0.35,
      knobY - knobR * 0.35,
      1.2,
      trackX,
      knobY,
      knobR
    );
    knobGrad.addColorStop(0, "#ffffff");
    knobGrad.addColorStop(0.55, "#f1f5f9");
    knobGrad.addColorStop(1, "#cbd5e1");
    ctx.fillStyle = knobGrad;
    ctx.beginPath();
    ctx.arc(trackX, knobY, knobR, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = activeAccent;
    ctx.lineWidth = 1.8;
    ctx.stroke();

    ctx.fillStyle = activeAccent;
    ctx.beginPath();
    ctx.arc(trackX, knobY, 2.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  function drawVectorSpeedometer(rect) {
    ctx.save();
    ctx.translate(rect.x, rect.y);

    ctx.fillStyle = "rgba(255, 255, 255, 0.62)";
    ctx.beginPath();
    ctx.roundRect(0, 0, rect.w, rect.h, 11);
    ctx.fill();

    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.80)";
    ctx.stroke();

    const cx = rect.w * 0.5;
    const cy = rect.h - 6;
    const rad = Math.min(rect.w * 0.43, rect.h - 10);

    ctx.strokeStyle = "rgba(51, 65, 85, 0.38)";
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

      ctx.strokeStyle = isRedZone ? "#dc2626" : isMajor ? "#0f172a" : "rgba(51, 65, 85, 0.45)";
      ctx.lineWidth = isMajor ? 1.4 : 0.8;

      const innerTick = rad - (isMajor ? 4.5 : 2.5);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * innerTick, cy + Math.sin(ang) * innerTick);
      ctx.lineTo(cx + Math.cos(ang) * rad, cy + Math.sin(ang) * rad);
      ctx.stroke();

      if (isMajor && rect.w >= 96) {
        const val = i * 10;
        const labelR = rad - 10;
        const lx = cx + Math.cos(ang) * labelR;
        const ly = cy + Math.sin(ang) * labelR;
        ctx.fillStyle = isRedZone ? "#dc2626" : "#1e293b";
        ctx.fillText(`${val}`, lx, ly);
      }
    }

    const kmh = Math.min(250, Math.round(Math.abs(speed)));
    ctx.fillStyle = "#0f172a";
    ctx.font = `600 ${Math.max(9, Math.round(rect.h * 0.24))}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(`${kmh}`, cx, cy - rad * 0.36);

    ctx.fillStyle = "#475569";
    ctx.font = "500 6px system-ui, -apple-system, sans-serif";
    ctx.fillText("KM/H", cx, cy - rad * 0.13);

    const ratio = Math.max(0, Math.min(1, jarum / SPEEDO_DISPLAY_MAX));
    const needleAng = Math.PI + ratio * Math.PI;

    ctx.strokeStyle = "#dc2626";
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(needleAng) * (rad - 3), cy + Math.sin(needleAng) * (rad - 3));
    ctx.stroke();

    ctx.fillStyle = "#0f172a";
    ctx.beginPath();
    ctx.arc(cx, cy, 3, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  // HUD keterangan atas responsif — Mode Terang Transparan + Tombol Day-Night Cycle
  function drawTopInfoHud(w, lighting) {
    const isNarrow = w < 540;
    const isUltraNarrow = w < 390;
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
    const pillX = 12;
    const pillY = 12;
    const pillW = w - 24;
    const pillH = 46;

    // Latar pill terang transparan (Frosted White Glass)
    ctx.fillStyle = "rgba(255, 255, 255, 0.64)";
    ctx.beginPath();
    ctx.roundRect(pillX, pillY, pillW, pillH, 14);
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.82)";
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Area teks lega (dikurangi ruang tombol Day-Night & tombol Menu di ujung kanan = 86px)
    const contentLeft = pillX + (isUltraNarrow ? 10 : 14);
    const contentRight = pillX + pillW - 88;
    const contentW = Math.max(140, contentRight - contentLeft);

    const fontSize = isUltraNarrow ? 9.5 : isNarrow ? 10.5 : 11.5;
    ctx.textBaseline = "middle";

    const colLeftMaxW = contentW * 0.34;
    const colCenterMaxW = contentW * 0.30;
    const colRightMaxW = contentW * 0.34;
    const centerX = contentLeft + contentW * 0.50;

    // Baris 1: Saldo Uang (kiri), Penumpang (tengah), Tilang (kanan)
    const row1Y = pillY + 15;
    ctx.font = `600 ${fontSize}px system-ui, -apple-system, sans-serif`;
    ctx.fillStyle = money < 0 ? "#dc2626" : "#047857";
    ctx.textAlign = "left";
    ctx.fillText(`💰 ${formatRupiah(money)}`, contentLeft, row1Y, colLeftMaxW);

    ctx.fillStyle = "#0369a1";
    ctx.textAlign = "center";
    ctx.fillText(
      isNarrow ? `👥 ${passengers}/${MAX_PASSENGERS}` : `👥 Penumpang: ${passengers}/${MAX_PASSENGERS}`,
      centerX,
      row1Y,
      colCenterMaxW
    );

    ctx.fillStyle = ticketsCount > 0 ? "#dc2626" : "#334155";
    ctx.textAlign = "right";
    ctx.fillText(`🎫 Tilang: ${ticketsCount}`, contentRight, row1Y, colRightMaxW);

    // Baris 2: Zona Bioma (kiri), Jarak Halte (tengah), Jam & Cuaca (kanan)
    const row2Y = pillY + 33;
    ctx.font = `500 ${fontSize - 0.5}px system-ui, -apple-system, sans-serif`;
    ctx.fillStyle = "#0f172a";
    ctx.textAlign = "left";
    ctx.fillText(`📍 ${zoneLabel}`, contentLeft, row2Y, colLeftMaxW);

    ctx.fillStyle = "#b45309";
    ctx.textAlign = "center";
    ctx.fillText(`🚏 Halte: ${distStr}`, centerX, row2Y, colCenterMaxW);

    ctx.fillStyle = "#1e293b";
    ctx.textAlign = "right";
    ctx.fillText(
      isNarrow ? `${lighting.clockStr} • ${weatherIcon}` : `${lighting.clockStr} ${lighting.timeTag} • ${weatherIcon}`,
      contentRight,
      row2Y,
      colRightMaxW
    );

    // Garis pemisah 1 (sebelum Tombol Day-Night Cycle)
    const timeDivX = pillX + pillW - 82;
    ctx.strokeStyle = "rgba(15, 23, 42, 0.14)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(timeDivX, pillY + 8);
    ctx.lineTo(timeDivX, pillY + pillH - 8);
    ctx.stroke();

    // Tombol Cepat Pengaturan Day-Night Cycle di HUD atas
    const timeCx = timeDivX + 21;
    ctx.font = "600 13px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(timeIcon, timeCx, pillY + 18);

    ctx.fillStyle = "#0f172a";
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
    ctx.strokeStyle = "rgba(15, 23, 42, 0.14)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(divX, pillY + 8);
    ctx.lineTo(divX, pillY + pillH - 8);
    ctx.stroke();

    // Ikon Menu / Pause (☰) gelap tajam di atas HUD terang
    const iconCx = divX + 20;
    const iconCy = pillY + pillH / 2;
    ctx.strokeStyle = "#0f172a";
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
    if (toastTimer > 0 && toastText) {
      bannerMsg = toastText;
    } else if (doorOpen && Math.abs(speed) > 10) {
      bannerMsg = "⚠️ PINTU TERBUKA! Tutup pintu (tombol PINTU / [O]) demi keselamatan!";
      bannerBg = "rgba(217, 119, 6, 0.94)";
    } else if (approachingRedLight) {
      bannerMsg = "🚦 LAMPU MERAH! Berhenti sebelum Zebra Cross atau kena Tilang!";
      bannerBg = "rgba(220, 38, 38, 0.92)";
    } else if (nearUnservedStop) {
      bannerMsg = doorOpen
        ? `🚏 ${nextStop.name}: Pintu terbuka! Pelankan bus hingga berhenti.`
        : `🚏 ${nextStop.name}! Berhenti & buka PINTU (${nextStop.waitCount} menunggu)`;
      bannerBg = "rgba(2, 132, 199, 0.92)";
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
  // 13. MAIN MENU, PAUSE MENU, PENGATURAN & LOAD/SAVE (MODE TERANG TRANSPARAN)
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
    ctx.fillStyle = "rgba(15, 23, 42, 0.14)";
    ctx.beginPath();
    ctx.roundRect(1, 3, w, h, isShort ? 11 : 14);
    ctx.fill();

    // Light Transparent Glass Fill
    const grad = ctx.createLinearGradient(0, 0, w, h);
    if (variant === "primary") {
      grad.addColorStop(0, isHovered ? "rgba(224, 242, 254, 0.92)" : "rgba(224, 242, 254, 0.78)");
      grad.addColorStop(1, isHovered ? "rgba(209, 250, 229, 0.92)" : "rgba(209, 250, 229, 0.78)");
    } else if (variant === "danger") {
      grad.addColorStop(0, isHovered ? "rgba(254, 226, 226, 0.92)" : "rgba(254, 226, 226, 0.78)");
      grad.addColorStop(1, isHovered ? "rgba(254, 202, 202, 0.92)" : "rgba(254, 202, 202, 0.78)");
    } else {
      grad.addColorStop(0, isHovered ? "rgba(255, 255, 255, 0.90)" : "rgba(255, 255, 255, 0.72)");
      grad.addColorStop(1, isHovered ? "rgba(241, 245, 249, 0.90)" : "rgba(241, 245, 249, 0.72)");
    }

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.roundRect(0, 0, w, h, isShort ? 11 : 14);
    ctx.fill();

    ctx.lineWidth = isHovered ? 2.0 : 1.4;
    ctx.strokeStyle =
      variant === "primary"
        ? "#0284c7"
        : variant === "danger"
          ? "#dc2626"
          : isHovered
            ? "#0284c7"
            : "rgba(255, 255, 255, 0.85)";
    ctx.stroke();

    ctx.fillStyle =
      variant === "primary" ? "#0369a1" : variant === "danger" ? "#b91c1c" : "#0f172a";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    if (subLabel) {
      ctx.font = `600 ${isShort ? 13.5 : 15}px system-ui, -apple-system, sans-serif`;
      ctx.fillText(label, w / 2, h * 0.37, w - 20);
      ctx.fillStyle = "#475569";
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
    const panelH = Math.min(475, h - 18);
    const px = (w - panelW) / 2;
    const py = (h - panelH) / 2;
    const isCompact = panelH < 400;

    ctx.save();
    ctx.fillStyle = "rgba(248, 250, 252, 0.35)";
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = "rgba(255, 255, 255, 0.78)";
    ctx.beginPath();
    ctx.roundRect(px, py, panelW, panelH, isCompact ? 16 : 20);
    ctx.fill();

    ctx.lineWidth = 1.6;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
    ctx.stroke();

    const titleY = py + (isCompact ? 20 : 28);
    ctx.fillStyle = "#0f172a";
    ctx.font = `600 ${isCompact ? 16 : 19}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(title, w / 2, titleY, panelW - 24);

    if (subtitle) {
      const subY = py + (isCompact ? 37 : 48);
      ctx.fillStyle = "#475569";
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
      {
        id: "set_orientation",
        title: "Orientasi Layar",
        desc: "Kunci orientasi aplikasi Otomatis, Landscape, atau Portrait",
        value:
          settings.orientationMode === "AUTO"
            ? "OTOMATIS"
            : settings.orientationMode === "LANDSCAPE"
              ? "LANDSCAPE"
              : "PORTRAIT",
        active: settings.orientationMode !== "AUTO",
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
      ctx.fillStyle = isHovered ? "rgba(255, 255, 255, 0.92)" : "rgba(255, 255, 255, 0.65)";
      ctx.beginPath();
      ctx.roundRect(rowX, curY, rowW, rowH, 11);
      ctx.fill();
      ctx.strokeStyle = isHovered ? "#0284c7" : "rgba(255, 255, 255, 0.85)";
      ctx.lineWidth = 1.2;
      ctx.stroke();

      const badgeW = isCompact ? 78 : 88;
      const badgeH = isCompact ? 22 : 26;
      const badgeX = rowX + rowW - badgeW - 10;
      const badgeY = curY + (rowH - badgeH) / 2;
      const textMaxW = Math.max(80, badgeX - (rowX + 12) - 8);

      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#0f172a";
      ctx.font = `600 ${isCompact ? 11.5 : 12.5}px system-ui, -apple-system, sans-serif`;
      ctx.fillText(r.title, rowX + 12, curY + rowH * 0.35, textMaxW);

      ctx.fillStyle = "#475569";
      ctx.font = `500 ${isCompact ? 9 : 10}px system-ui, -apple-system, sans-serif`;
      ctx.fillText(r.desc, rowX + 12, curY + rowH * 0.72, textMaxW);

      ctx.fillStyle = r.active ? "rgba(224, 242, 254, 0.90)" : "rgba(226, 232, 240, 0.75)";
      ctx.beginPath();
      ctx.roundRect(badgeX, badgeY, badgeW, badgeH, 8);
      ctx.fill();
      ctx.strokeStyle = r.active ? "#0284c7" : "#94a3b8";
      ctx.lineWidth = 1.2;
      ctx.stroke();

      ctx.fillStyle = r.active ? "#0369a1" : "#475569";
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
      ctx.fillStyle = isHovered ? "rgba(255, 255, 255, 0.92)" : "rgba(255, 255, 255, 0.65)";
      ctx.beginPath();
      ctx.roundRect(rowX, curY, rowW, rowH, 11);
      ctx.fill();
      ctx.strokeStyle = isHovered ? "#0284c7" : data ? "#059669" : "rgba(255, 255, 255, 0.85)";
      ctx.lineWidth = 1.4;
      ctx.stroke();

      const topLineY = curY + (rowH < 46 ? rowH * 0.34 : 19);
      const botLineY = curY + (rowH < 46 ? rowH * 0.71 : 38);

      ctx.textAlign = "left";
      ctx.textBaseline = "middle";

      ctx.fillStyle = data ? "#0369a1" : "#64748b";
      ctx.font = `600 ${isCompact ? 11 : 12}px system-ui, -apple-system, sans-serif`;
      ctx.fillText(s.label, rowX + 12, topLineY);

      if (data) {
        ctx.fillStyle = "#0f172a";
        ctx.font = `600 ${isCompact ? 11 : 12}px system-ui, -apple-system, sans-serif`;
        ctx.fillText(
          `${formatRupiah(data.money)} • 👥 ${data.passengers} • ${data.distanceKm || "0.0"} km`,
          rowX + 12,
          botLineY,
          rowW - 24
        );

        ctx.textAlign = "right";
        ctx.fillStyle = "#475569";
        ctx.font = `500 ${isCompact ? 9.5 : 10.5}px system-ui, -apple-system, sans-serif`;
        ctx.fillText(data.savedAt || "", rowX + rowW - 12, topLineY);
      } else {
        ctx.fillStyle = "#64748b";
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
    // Backdrop terang transparan lembut di atas pemandangan game live
    const bgOverlay = ctx.createLinearGradient(0, 0, 0, h);
    bgOverlay.addColorStop(0, "rgba(255, 255, 255, 0.34)");
    bgOverlay.addColorStop(0.5, "rgba(248, 250, 252, 0.24)");
    bgOverlay.addColorStop(1, "rgba(241, 245, 249, 0.42)");
    ctx.fillStyle = bgOverlay;
    ctx.fillRect(0, 0, w, h);

    const isPortrait = h > w;
    const isShortLandscape = !isPortrait && h < 420;
    const centerX = w / 2;
    const titleY = isPortrait ? h * 0.22 : isShortLandscape ? Math.max(66, h * 0.19) : h * 0.23;

    // Pill Jam & Mode Waktu di bagian atas Main Menu (Mode Terang Transparan)
    const clockBadge = `🕒 ${lighting.clockStr} (${lighting.timeTag})`;
    ctx.font = "600 11.5px system-ui, -apple-system, sans-serif";
    const cbW = ctx.measureText(clockBadge).width + 24;
    const badgeY = titleY - (isShortLandscape ? 46 : 58);
    ctx.fillStyle = "rgba(255, 255, 255, 0.72)";
    ctx.beginPath();
    ctx.roundRect(centerX - cbW / 2, badgeY, cbW, 24, 12);
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.90)";
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.fillStyle = "#0369a1";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(clockBadge, centerX, badgeY + 12);

    // Judul Utama Game: BMS TRANS 2D + Tulisan Kecil SIMULATOR di bawahnya
    ctx.save();
    ctx.shadowColor = "rgba(255, 255, 255, 0.85)";
    ctx.shadowBlur = 14;
    ctx.fillStyle = "#0f172a";
    ctx.font = `600 ${isPortrait ? 31 : isShortLandscape ? 28 : 40}px system-ui, -apple-system, sans-serif`;
    ctx.fillText("BMS TRANS 2D", centerX, titleY, w - 32);
    ctx.restore();

    // Tulisan kecil "SIMULATOR" tepat di bawah judul game
    const simY = titleY + (isPortrait ? 22 : isShortLandscape ? 19 : 26);
    ctx.font = `600 ${isPortrait ? 11 : isShortLandscape ? 10 : 12.5}px system-ui, -apple-system, sans-serif`;
    const simLabel = "S I M U L A T O R";
    const simW = ctx.measureText(simLabel).width;
    ctx.fillStyle = "#b91c1c";
    ctx.fillText(simLabel, centerX, simY, w - 32);

    ctx.strokeStyle = "rgba(185, 28, 28, 0.45)";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(centerX - simW / 2 - 26, simY);
    ctx.lineTo(centerX - simW / 2 - 8, simY);
    ctx.moveTo(centerX + simW / 2 + 8, simY);
    ctx.lineTo(centerX + simW / 2 + 26, simY);
    ctx.stroke();

    ctx.fillStyle = "#1e293b";
    ctx.font = `500 ${isPortrait ? 11.5 : isShortLandscape ? 11 : 13}px system-ui, -apple-system, sans-serif`;
    ctx.fillText(
      "Simulasi Bus Antar Kota • Day & Night Cycle",
      centerX,
      simY + (isShortLandscape ? 17 : 22),
      w - 32
    );

    // 3 Tombol Utama: PLAY, LOAD SAVE GAME, PENGATURAN
    const btnW = Math.min(310, w - 48);
    const btnH = isShortLandscape ? 42 : 54;
    const btnGap = isShortLandscape ? 8 : 14;
    const startY = titleY + (isPortrait ? 78 : isShortLandscape ? 54 : 76);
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
  function applyCanvasTransform() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (isVirtualRotated) {
      ctx.setTransform(0, -dpr, dpr, 0, 0, canvas.height);
    } else {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  function resize() {
    const vv = window.visualViewport;
    const rect = canvas.getBoundingClientRect();
    const rawW = Math.max(1, Math.round(vv ? vv.width : rect.width || window.innerWidth));
    const rawH = Math.max(1, Math.round(vv ? vv.height : rect.height || window.innerHeight));

    // Jangan memutar canvas secara virtual; biarkan orientasi mengikuti jendela aplikasi secara native
    isVirtualRotated = false;
    viewW = rawW;
    viewH = rawH;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(rawW * dpr);
    canvas.height = Math.floor(rawH * dpr);
    applyCanvasTransform();
  }
  window.addEventListener("resize", resize);
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", resize);
  }
  if (screen.orientation && typeof screen.orientation.addEventListener === "function") {
    screen.orientation.addEventListener("change", () => {
      if (settings.orientationMode !== "AUTO") {
        applyOrientationSetting(false);
      }
    });
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && settings.orientationMode !== "AUTO") {
      applyOrientationSetting(false);
    }
  });
  applyOrientationSetting(false);

  function drawCloud(x, y, scale, cloudDarkness) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    const alpha = 0.22 + cloudDarkness * 0.45;
    const lum = Math.round(255 - cloudDarkness * 165);
    ctx.fillStyle = `rgba(${lum}, ${lum}, ${Math.min(255, lum + 12)}, ${alpha})`;
    ctx.beginPath();
    ctx.arc(0, 0, 24, 0, Math.PI * 2);
    ctx.arc(22, -6, 28, 0, Math.PI * 2);
    ctx.arc(48, 0, 22, 0, Math.PI * 2);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  function drawPlayerBusEntity(lampsOn) {
    ctx.save();
    ctx.translate(bus.x, bus.y);
    ctx.rotate(bus.angle);

    ctx.fillStyle = "rgba(9, 13, 22, 0.42)";
    ctx.beginPath();
    ctx.ellipse(2, 0, 118, 3.8, 0, 0, Math.PI * 2);
    ctx.fill();

    const idleVibY = !ss ? Math.sin(simTime * 48) * 0.35 : 0;

    ctx.save();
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
    const tileW = tile.width;
    const startIdx = Math.floor((shiftX - tileW) / tileW);
    const endIdx = Math.ceil((shiftX + viewW + tileW) / tileW);
    for (let i = startIdx; i <= endIdx; i++) {
      ctx.drawImage(tile, i * tileW - shiftX, horizonY - tile.height + yOffset);
    }
    ctx.restore();
  }

  const SKY_PALETTES_DAY = [
    { top: [15, 41, 74], mid: [29, 78, 216], bot: [96, 165, 250] },
    { top: [15, 41, 74], mid: [3, 105, 161], bot: [125, 211, 252] },
    { top: [9, 21, 43], mid: [30, 58, 138], bot: [59, 130, 246] },
  ];

  const SKY_PALETTE_NIGHT = {
    top: [11, 22, 52],
    mid: [20, 38, 82],
    bot: [32, 58, 114],
  };

  const SKY_PALETTE_OVERCAST = {
    top: [30, 41, 59],
    mid: [51, 65, 85],
    bot: [71, 85, 105],
  };

  const FAR_TILES = [farMountainTile, farVillageTile, farCityTile];
  const NEAR_TILES = [nearHillTile, nearVillageTile, nearCityTile];

  function drawRainOverlay(w, h, stepScale = 1.0) {
    if (weatherRainIntensity <= 0.02) return;
    ctx.save();
    ctx.strokeStyle = `rgba(186, 230, 253, ${0.18 + weatherRainIntensity * 0.36})`;
    ctx.lineWidth = 1.4;
    ctx.lineCap = "round";

    const windShift = -4.5 - speed * 0.12;
    const activeDrops = Math.floor(rainDrops.length * weatherRainIntensity);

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
      ctx.lineTo(d.x + windShift * 0.9, d.y + d.len);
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

    applyCanvasTransform();
    stepSimulation(dt, stepScale);

    const w = viewW;
    const h = viewH;
    const isPortrait = h > w;
    const zoneBlend = getZoneBlend(bus.x);
    const lighting = getLightingState();

    // 1. Dynamic Real-Time Sky Gradient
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

    const skyGrad = ctx.createLinearGradient(0, 0, 0, h * 0.72);
    skyGrad.addColorStop(0, finalTop);
    skyGrad.addColorStop(0.55, finalMid);
    skyGrad.addColorStop(1, finalBot);
    ctx.fillStyle = skyGrad;
    ctx.fillRect(0, 0, w, h);

    if (lighting.twilight > 0.02) {
      const sunsetGrad = ctx.createLinearGradient(0, h * 0.15, 0, h * 0.65);
      sunsetGrad.addColorStop(0, "rgba(251, 146, 60, 0)");
      sunsetGrad.addColorStop(0.6, `rgba(249, 115, 22, ${lighting.twilight * 0.34})`);
      sunsetGrad.addColorStop(1, `rgba(253, 224, 71, ${lighting.twilight * 0.25})`);
      ctx.fillStyle = sunsetGrad;
      ctx.fillRect(0, 0, w, h * 0.65);
    }

    if (lighting.dayFactor < 0.35 && weatherCloudiness < 0.6) {
      const starAlpha = (0.35 - lighting.dayFactor) * 2.4 * (1 - weatherCloudiness);
      ctx.fillStyle = `rgba(248, 250, 252, ${Math.min(0.85, starAlpha)})`;
      for (let s = 0; s < 36; s++) {
        const sx = (hashSeed(s * 13 + 1) * w + bus.x * 0.01) % w;
        const sy = hashSeed(s * 13 + 2) * (h * 0.36);
        const sr = 0.8 + (s % 3) * 0.5;
        ctx.beginPath();
        ctx.arc(sx, sy, sr, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Real-time Sun & Moon Arc across sky (06:00 -> 18:00 Matahari, 18:00 -> 06:00 Bulan)
    if (dayPhase >= 0.22 && dayPhase <= 0.78 && weatherCloudiness < 0.85) {
      const sunProg = Math.max(0, Math.min(1, (dayPhase - 0.22) / 0.56));
      const sunX = w * (0.14 + sunProg * 0.72);
      const sunArc = Math.sin(sunProg * Math.PI);
      const sunY = (isPortrait ? h * 0.28 : h * 0.34) - sunArc * (isPortrait ? h * 0.16 : h * 0.20);
      const sunAlpha = Math.min(1, lighting.dayFactor * 1.3) * (1 - weatherCloudiness * 0.8);

      ctx.fillStyle = `rgba(254, 249, 195, ${0.9 * sunAlpha})`;
      ctx.beginPath();
      ctx.arc(sunX, sunY, 24, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = `rgba(254, 249, 195, ${0.18 * sunAlpha})`;
      ctx.beginPath();
      ctx.arc(sunX, sunY, 44, 0, Math.PI * 2);
      ctx.fill();
    } else if (lighting.dayFactor <= 0.25 && weatherCloudiness < 0.75) {
      const nightProg = dayPhase > 0.75 ? (dayPhase - 0.75) / 0.5 : (dayPhase + 0.25) / 0.5;
      const moonX = w * (0.16 + Math.max(0, Math.min(1, nightProg)) * 0.68);
      const moonArc = Math.sin(Math.max(0, Math.min(1, nightProg)) * Math.PI);
      const moonY = (isPortrait ? h * 0.26 : h * 0.30) - moonArc * (isPortrait ? h * 0.14 : h * 0.18);
      const moonAlpha = Math.min(1, (0.25 - lighting.dayFactor) * 4) * (1 - weatherCloudiness);

      ctx.fillStyle = `rgba(226, 232, 240, ${0.85 * moonAlpha})`;
      ctx.beginPath();
      ctx.arc(moonX, moonY, 18, 0, Math.PI * 2);
      ctx.fill();
    }

    const cloudCount = weatherCloudiness > 0.3 ? 6 : 2;
    const baseCloudY = isPortrait ? h * 0.15 : h * 0.18;
    for (let c = 0; c < cloudCount; c++) {
      const speedMult = 8 + c * 2.5;
      const offsetFrac = (c * 0.27) % 1.0;
      const cloudDrift = (((simTime * speedMult + bus.x * 0.04) % (w + 280)) + (w + 280)) % (w + 280);
      const cx = ((w * offsetFrac - cloudDrift) + w + 280) % (w + 280) - 120;
      const cy = baseCloudY + (c % 3) * 24;
      drawCloud(cx, cy, 0.85 + (c % 3) * 0.28, weatherCloudiness);
    }

    const camX = bus.x - w * (isPortrait ? 0.44 : 0.38);
    const camY = bus.y - h * (isPortrait ? 0.58 : 0.55);

    // 2. Multi-Biome Parallax Background
    const horizonY = bus.y - camY + 48;
    const farShift = camX * 0.18;
    const nearShift = camX * 0.42;

    drawParallaxLayer(FAR_TILES[zoneBlend.zoneA], farShift, horizonY, 30, w, 1.0);
    if (zoneBlend.t > 0.001) {
      drawParallaxLayer(FAR_TILES[zoneBlend.zoneB], farShift, horizonY, 30, w, zoneBlend.t);
    }

    drawParallaxLayer(NEAR_TILES[zoneBlend.zoneA], nearShift, horizonY, 24, w, 1.0);
    if (zoneBlend.t > 0.001) {
      drawParallaxLayer(NEAR_TILES[zoneBlend.zoneB], nearShift, horizonY, 24, w, zoneBlend.t);
    }

    // 3. World Space
    ctx.save();
    ctx.translate(-camX, -camY);

    drawUnlimitedRoad(camX, w, h, lighting.lampsOn);

    particles.forEach((p) => {
      const alpha = (1 - p.life / p.maxLife) * p.alpha;
      ctx.fillStyle = `rgba(226, 232, 240, ${Math.max(0, alpha)})`;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    });

    const renderQueue = [{ sortY: bus.y, draw: () => drawPlayerBusEntity(lighting.lampsOn) }];
    for (const car of npcCars) {
      if (car.x > camX - 280 && car.x < camX + w + 280) {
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

    ctx.restore();

    // 4. Balanced Atmospheric Night Gradient (Tidak Terlalu Gelap) & Additive World Light Pass
    if (lighting.darkness > 0.015) {
      ctx.save();
      const nightGrad = ctx.createLinearGradient(0, 0, 0, h);
      nightGrad.addColorStop(0.0, `rgba(8, 16, 38, ${lighting.darkness * 0.95})`);
      nightGrad.addColorStop(0.55, `rgba(12, 24, 54, ${lighting.darkness * 0.65})`);
      nightGrad.addColorStop(1.0, `rgba(15, 28, 62, ${lighting.darkness * 0.42})`);
      ctx.fillStyle = nightGrad;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }

    // 4B. Clean World-Space Streetlight & Bus Stop Illumination (Soft & Crisp)
    if (lighting.lampsOn) {
      ctx.save();
      ctx.translate(-camX, -camY);
      ctx.globalCompositeOperation = "lighter";

      const propSpacing = 320;
      const firstSlot = Math.floor((camX - 300) / propSpacing);
      const lastSlot = Math.ceil((camX + w + 300) / propSpacing);
      const neonColors = [
        "rgba(56, 189, 248, 0.24)",
        "rgba(244, 63, 94, 0.24)",
        "rgba(52, 211, 153, 0.22)",
        "rgba(250, 204, 21, 0.24)",
      ];

      for (let slot = firstSlot; slot <= lastSlot; slot++) {
        const px = slot * propSpacing + 90;
        if (isNearAnyBusStop(px, 240)) continue;
        const { zoneA, zoneB, t } = getZoneBlend(px);
        const zone = hashSeed(slot * 7 + 9) < t ? zoneB : zoneA;
        if (zone === 2) {
          const roadInfo = getRoadAtX(px, -74);
          const lx = px + 53;
          const ly = roadInfo.y - 83;

          const pjuCone = ctx.createLinearGradient(lx, ly, lx, ly + 115);
          pjuCone.addColorStop(0, "rgba(254, 240, 138, 0.22)");
          pjuCone.addColorStop(0.65, "rgba(254, 240, 138, 0.07)");
          pjuCone.addColorStop(1, "rgba(254, 240, 138, 0.0)");
          ctx.fillStyle = pjuCone;
          ctx.beginPath();
          ctx.moveTo(lx - 3, ly);
          ctx.lineTo(lx + 3, ly);
          ctx.lineTo(lx + 42, ly + 115);
          ctx.lineTo(lx - 42, ly + 115);
          ctx.closePath();
          ctx.fill();

          if (hashSeed(slot * 3 + 1) < 0.72) {
            const nCol = neonColors[Math.abs(slot) % neonColors.length];
            ctx.fillStyle = nCol;
            ctx.beginPath();
            ctx.roundRect(px - 44, roadInfo.y - 29, 88, 10, 4);
            ctx.fill();
          }
        }
      }

      for (let i = 0; i < busStops.length; i++) {
        const stop = busStops[i];
        if (stop.x < camX - 320 || stop.x > camX + w + 320) continue;
        const sRoad = getRoadAtX(stop.x, -66);
        const hGlow = ctx.createRadialGradient(stop.x, sRoad.y - 36, 6, stop.x, sRoad.y - 18, 85);
        hGlow.addColorStop(0, "rgba(125, 211, 252, 0.22)");
        hGlow.addColorStop(0.55, "rgba(56, 189, 248, 0.07)");
        hGlow.addColorStop(1, "rgba(56, 189, 248, 0.0)");
        ctx.fillStyle = hGlow;
        ctx.beginPath();
        ctx.arc(stop.x, sRoad.y - 24, 85, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
    }

    if (lightningFlash > 0.01) {
      ctx.save();
      ctx.fillStyle = `rgba(224, 242, 254, ${lightningFlash * 0.45})`;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }

    // 5. Weather Rain Particles
    drawRainOverlay(w, h, gameState === "PLAYING" && activeModal === null ? stepScale : 0);

    // 6. UI Layer berdasarkan gameState
    if (gameState === "MENU") {
      drawMainMenuOverlay(w, h, lighting);
      requestAnimationFrame(render);
      return;
    }

    // Gameplay HUD
    menuButtons = [];
    drawTopInfoHud(w, lighting);

    const hud = computeHudLayout(w, h);
    hitboxes = hud;

    drawVectorPedal(hud.rem, "REM", remPressed, "#f87171");
    drawVectorPedal(hud.gas, "GAS", gasPressed, "#38bdf8");

    drawVectorButton(
      hud.horn,
      horn,
      horn ? "rgba(254, 240, 138, 0.90)" : "rgba(255, 255, 255, 0.62)",
      horn ? "#eab308" : "rgba(255, 255, 255, 0.82)",
      (g, bw, bh) => {
        g.fillStyle = horn ? "#b45309" : "#0f172a";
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

    // Tombol Mekanik Pintu Bus (PINTU) — Mode Terang Transparan
    drawVectorButton(
      hud.door,
      doorOpen,
      doorOpen ? "rgba(209, 250, 229, 0.90)" : "rgba(255, 255, 255, 0.62)",
      doorOpen ? "#10b981" : "rgba(255, 255, 255, 0.82)",
      (g, bw, bh) => {
        const cx = bw / 2;
        const cy = bh / 2 - 3;
        const strokeCol = doorOpen ? "#047857" : "#0f172a";

        g.strokeStyle = strokeCol;
        g.lineWidth = 1.6;
        g.beginPath();
        g.roundRect(cx - 8, cy - 8, 16, 15, 2.5);
        g.stroke();

        const gapOpen = doorOpen ? 4.5 : 0.8;
        g.fillStyle = doorOpen ? "#059669" : "#475569";
        g.fillRect(cx - 6.5, cy - 6.5, 6 - gapOpen * 0.6, 12);
        g.fillRect(cx + 0.5 + gapOpen * 0.6, cy - 6.5, 6 - gapOpen * 0.6, 12);

        g.fillStyle = doorOpen ? "#047857" : "#0f172a";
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
      engineRunning ? "rgba(224, 242, 254, 0.90)" : "rgba(255, 255, 255, 0.62)",
      engineRunning ? "#0284c7" : "rgba(255, 255, 255, 0.82)",
      (g, bw, bh) => {
        const cx = bw / 2, cy = bh / 2, r = 8;
        g.strokeStyle = engineRunning ? "#0284c7" : "#0f172a";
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

    requestAnimationFrame(render);
  }

  requestAnimationFrame(render);
})();
