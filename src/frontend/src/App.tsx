import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  Battery,
  Bluetooth,
  Cpu,
  FolderOpen,
  Music,
  Music2,
  Radio,
  Shield,
  Volume2,
  Wifi,
  Zap,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useActor } from "./hooks/useActor";

// ─── Types ────────────────────────────────────────────────────────────────────
interface Settings {
  boosterLevel: bigint;
  volume: bigint;
  eqBands: Array<bigint>;
  superPowerMode: boolean;
}

// ─── Constants ────────────────────────────────────────────────────────────────
const EQ_FREQ_LABELS = [
  "60Hz",
  "170Hz",
  "310Hz",
  "600Hz",
  "1kHz",
  "3kHz",
  "6kHz",
  "12kHz",
  "14kHz",
  "16kHz",
];
const EQ_BAND_COUNT = 10;
const BATTERY_CHARGE_MS = 20000; // 20 seconds

// ─── Backend Hooks ────────────────────────────────────────────────────────────
function useGetSettings() {
  const { actor, isFetching } = useActor();
  return useQuery<Settings>({
    queryKey: ["settings"],
    queryFn: async () => {
      if (!actor) throw new Error("No actor");
      return actor.getSettings();
    },
    enabled: !!actor && !isFetching,
  });
}

function useSetVolume() {
  const { actor } = useActor();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (val: number) => {
      if (actor) await actor.setVolume(BigInt(val));
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["settings"] }),
  });
}

function useSetBooster() {
  const { actor } = useActor();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (val: number) => {
      if (actor) await actor.setBoosterLevel(BigInt(val));
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["settings"] }),
  });
}

function useSetSuperPower() {
  const { actor } = useActor();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (val: boolean) => {
      if (actor) await actor.setSuperPowerMode(val);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["settings"] }),
  });
}

function useSetEqBands() {
  const { actor } = useActor();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (bands: number[]) => {
      if (actor) await actor.setEqBands(bands.map((b) => BigInt(b)));
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["settings"] }),
  });
}

// ─── Web Audio Hook ───────────────────────────────────────────────────────────
function useWebAudio() {
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const gainRef = useRef<GainNode | null>(null);
  const eqNodesRef = useRef<BiquadFilterNode[]>([]);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const startTimeRef = useRef<number>(0);
  const startOffsetRef = useRef<number>(0);
  const audioBufferRef = useRef<AudioBuffer | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [fileName, setFileName] = useState<string | null>(null);
  const [audioLoaded, setAudioLoaded] = useState(false);
  const timerRef = useRef<number | null>(null);

  const initAudioCtx = useCallback(() => {
    if (!audioCtxRef.current) {
      const ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      const gain = ctx.createGain();

      // Build 10-band EQ chain
      const eqNodes: BiquadFilterNode[] = EQ_FREQ_LABELS.map((_, i) => {
        const filter = ctx.createBiquadFilter();
        filter.type =
          i === 0
            ? "lowshelf"
            : i === EQ_BAND_COUNT - 1
              ? "highshelf"
              : "peaking";
        const freqs = [
          60, 170, 310, 600, 1000, 3000, 6000, 12000, 14000, 16000,
        ];
        filter.frequency.value = freqs[i];
        filter.gain.value = 0;
        filter.Q.value = 1.4;
        return filter;
      });

      // Chain: gain -> eq[0] -> eq[1] -> ... -> analyser -> destination
      gain.connect(eqNodes[0]);
      for (let i = 0; i < eqNodes.length - 1; i++) {
        eqNodes[i].connect(eqNodes[i + 1]);
      }
      eqNodes[eqNodes.length - 1].connect(analyser);
      analyser.connect(ctx.destination);

      audioCtxRef.current = ctx;
      analyserRef.current = analyser;
      gainRef.current = gain;
      eqNodesRef.current = eqNodes;
    }
    return audioCtxRef.current;
  }, []);

  const stopCurrent = useCallback(() => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (sourceRef.current) {
      try {
        sourceRef.current.stop();
      } catch {
        // already stopped
      }
      sourceRef.current.disconnect();
      sourceRef.current = null;
    }
  }, []);

  const loadFile = useCallback(
    (file: File) => {
      const ctx = initAudioCtx();
      const reader = new FileReader();
      reader.onload = async (e) => {
        const arrayBuf = e.target?.result as ArrayBuffer;
        if (!arrayBuf) return;
        try {
          if (ctx.state === "suspended") await ctx.resume();
          const audioBuffer = await ctx.decodeAudioData(arrayBuf);
          audioBufferRef.current = audioBuffer;
          setFileName(file.name.replace(/\.[^/.]+$/, ""));
          setDuration(audioBuffer.duration);
          setAudioLoaded(true);
          setCurrentTime(0);
          startOffsetRef.current = 0;
        } catch (err) {
          console.error("Audio decode error:", err);
        }
      };
      reader.readAsArrayBuffer(file);
    },
    [initAudioCtx],
  );

  const play = useCallback(() => {
    const ctx = audioCtxRef.current;
    const buffer = audioBufferRef.current;
    const gain = gainRef.current;
    if (!ctx || !buffer || !gain) return;

    stopCurrent();

    if (ctx.state === "suspended") {
      ctx.resume();
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(gain);
    source.onended = () => {
      setIsPlaying(false);
      setCurrentTime(0);
      startOffsetRef.current = 0;
      if (timerRef.current) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };

    const offset = startOffsetRef.current;
    source.start(0, offset);
    startTimeRef.current = ctx.currentTime - offset;
    sourceRef.current = source;
    setIsPlaying(true);

    timerRef.current = window.setInterval(() => {
      if (audioCtxRef.current && sourceRef.current) {
        const t = audioCtxRef.current.currentTime - startTimeRef.current;
        setCurrentTime(Math.min(t, buffer.duration));
      }
    }, 100);
  }, [stopCurrent]);

  const pause = useCallback(() => {
    if (!audioCtxRef.current || !sourceRef.current) return;
    const elapsed = audioCtxRef.current.currentTime - startTimeRef.current;
    startOffsetRef.current = elapsed;
    stopCurrent();
    setIsPlaying(false);
  }, [stopCurrent]);

  const stop = useCallback(() => {
    stopCurrent();
    startOffsetRef.current = 0;
    setIsPlaying(false);
    setCurrentTime(0);
  }, [stopCurrent]);

  const setVolume = useCallback((vol: number) => {
    if (gainRef.current) {
      gainRef.current.gain.value = vol / 100;
    }
  }, []);

  const setEqBand = useCallback((index: number, gainDb: number) => {
    const node = eqNodesRef.current[index];
    if (node) {
      node.gain.value = gainDb;
    }
  }, []);

  const getAnalyser = useCallback(() => analyserRef.current, []);

  return {
    isPlaying,
    currentTime,
    duration,
    fileName,
    audioLoaded,
    loadFile,
    play,
    pause,
    stop,
    setVolume,
    setEqBand,
    getAnalyser,
    initAudioCtx,
  };
}

// ─── Canvas Visualizer ────────────────────────────────────────────────────────
function AudioVisualizer({
  getAnalyser,
  isPlaying,
  superPower,
}: {
  getAnalyser: () => AnalyserNode | null;
  isPlaying: boolean;
  superPower: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const idleFrameRef = useRef(0);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const draw = () => {
      rafRef.current = requestAnimationFrame(draw);
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      // Background
      ctx.fillStyle = "oklch(0.08 0.02 255)";
      ctx.fillRect(0, 0, w, h);

      const analyser = getAnalyser();
      if (analyser && isPlaying) {
        const bufLen = analyser.frequencyBinCount;
        const dataArray = new Uint8Array(bufLen);
        analyser.getByteFrequencyData(dataArray);

        const barWidth = (w / bufLen) * 2.5;
        let x = 0;
        for (let i = 0; i < bufLen; i++) {
          const barH = (dataArray[i] / 255) * h * 0.9;
          const hue = superPower
            ? 55 + (i / bufLen) * 30
            : 210 + (i / bufLen) * 20;
          const lightness = superPower ? 0.72 : 0.65;
          const chroma = superPower ? 0.2 : 0.22;
          ctx.fillStyle = `oklch(${lightness} ${chroma} ${hue})`;
          ctx.shadowColor = `oklch(${lightness} ${chroma} ${hue} / 0.6)`;
          ctx.shadowBlur = 6;
          ctx.fillRect(x, h - barH, barWidth - 1, barH);
          x += barWidth;
          if (x > w) break;
        }
      } else {
        // Idle animation
        idleFrameRef.current += 0.03;
        const barCount = 48;
        const barW = w / barCount;
        for (let i = 0; i < barCount; i++) {
          const t = idleFrameRef.current;
          const barH = (Math.sin(i * 0.4 + t) * 0.5 + 0.5) * h * 0.2 + 4;
          const hue = superPower ? 55 + i * 1.5 : 210 + i * 1.2;
          ctx.fillStyle = `oklch(0.45 0.12 ${hue} / 0.5)`;
          ctx.shadowColor = "transparent";
          ctx.shadowBlur = 0;
          ctx.fillRect(i * barW + 1, h - barH, barW - 2, barH);
        }
      }
    };

    draw();
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [getAnalyser, isPlaying, superPower]);

  return (
    <canvas
      ref={canvasRef}
      width={640}
      height={120}
      className="w-full rounded"
      style={{ background: "oklch(0.08 0.02 255)" }}
    />
  );
}

// ─── Panel Wrapper ────────────────────────────────────────────────────────────
function Panel({
  children,
  className = "",
  variant = "blue",
}: {
  children: React.ReactNode;
  className?: string;
  variant?: "blue" | "amber" | "green" | "red";
}) {
  const borderClass =
    variant === "amber"
      ? "panel-border-amber"
      : variant === "green"
        ? "panel-border-green"
        : "panel-border-blue";
  return (
    <div className={`rounded-lg bg-navy-mid ${borderClass} ${className}`}>
      {children}
    </div>
  );
}

function PanelHeader({
  icon,
  title,
  badge,
  variant = "blue",
}: {
  icon: React.ReactNode;
  title: string;
  badge?: React.ReactNode;
  variant?: "blue" | "amber" | "green";
}) {
  const iconColor =
    variant === "amber"
      ? "text-amber-hot"
      : variant === "green"
        ? "text-green-signal"
        : "text-electric-blue-bright";
  const borderColor =
    variant === "amber"
      ? "border-amber-hot/20"
      : variant === "green"
        ? "border-green-signal/20"
        : "border-electric-blue/15";
  return (
    <div
      className={`flex items-center gap-2 px-4 py-2.5 border-b ${borderColor}`}
    >
      <span className={iconColor}>{icon}</span>
      <span className="font-display font-bold text-xs tracking-widest uppercase text-foreground/90">
        {title}
      </span>
      {badge && <div className="ml-auto">{badge}</div>}
    </div>
  );
}

// ─── System Ticker ────────────────────────────────────────────────────────────
const TICKER_MSGS = [
  "SCANNING 700,000 SOFTWARE TOOLS",
  "SYSTEM HEALTH: 100%",
  "AUTO-HEALING ACTIVE 9.0",
  "ZERO ERRORS DETECTED",
  "9.0 SYSTEM MONITOR ONLINE",
  "ALL 20 CORES STABLE",
  "800,000W TITANIUM BATTERY: OPTIMAL",
  "20 SMART CHIPS: SYNCHRONIZED",
  "ZERO LAG DETECTED",
  "NOISE FLOOR: ZERO",
  "DA BEA STABILIZER: RANGE 800,000–900,000",
  "INTELLIGENT AMP: CORRECTS NOT LIMITS",
  "NEVER COLLAPSES | NEVER LAGS | NEVER SHUTS",
  "at/Bt/ct/d HIGH TOP ADVANCE CLASSES",
];

function SystemTicker() {
  const msg = TICKER_MSGS.join("  ◆  ");
  const doubled = `${msg}  ◆  ${msg}`;
  return (
    <div className="overflow-hidden w-full bg-navy-mid border-b border-electric-blue/20 py-1.5">
      <div className="ticker-inner text-xs font-mono text-electric-blue-bright/80 tracking-widest">
        {doubled}
      </div>
    </div>
  );
}

// ─── 1. APP HEADER ────────────────────────────────────────────────────────────
function AppHeader({ trackName }: { trackName: string }) {
  return (
    <header
      className="relative px-6 py-6 text-center"
      style={{
        background:
          "linear-gradient(180deg, oklch(0.12 0.03 255), oklch(0.07 0.018 255))",
        borderBottom: "1px solid oklch(0.65 0.22 220 / 0.25)",
      }}
    >
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            "radial-gradient(ellipse at 50% -10%, oklch(0.65 0.22 220 / 0.15) 0%, transparent 65%)",
        }}
      />
      <motion.div
        initial={{ opacity: 0, y: -24 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.9, ease: [0.22, 1, 0.36, 1] }}
        className="relative z-10"
      >
        {/* Award badge */}
        <div className="flex justify-center mb-2">
          <motion.div
            className="inline-flex items-center gap-2 px-4 py-1 rounded-full text-xs font-mono font-bold tracking-widest"
            style={{
              background: "oklch(0.72 0.18 55 / 0.15)",
              border: "1px solid oklch(0.72 0.18 55 / 0.5)",
              color: "oklch(0.85 0.18 55)",
            }}
            animate={{
              boxShadow: [
                "0 0 10px oklch(0.72 0.18 55 / 0.3)",
                "0 0 25px oklch(0.72 0.18 55 / 0.6)",
                "0 0 10px oklch(0.72 0.18 55 / 0.3)",
              ],
            }}
            transition={{ duration: 2, repeat: Number.POSITIVE_INFINITY }}
          >
            ★ AWARD WINNING NUMBER 1 ★
          </motion.div>
        </div>

        <h1
          className="text-4xl md:text-5xl font-display font-black tracking-widest uppercase"
          style={{
            color: "oklch(0.88 0.25 215)",
            textShadow:
              "0 0 30px oklch(0.65 0.22 220 / 0.9), 0 0 70px oklch(0.65 0.22 220 / 0.4)",
          }}
        >
          GERROD PHILLIN
        </h1>
        <p
          className="mt-1 text-base font-mono tracking-[0.25em] uppercase"
          style={{ color: "oklch(0.72 0.18 55)" }}
        >
          Engineer / Product Designer
        </p>
        <div className="flex flex-wrap items-center justify-center gap-4 mt-3">
          <span
            className="text-xs font-mono px-3 py-1 rounded"
            style={{
              background: "oklch(0.65 0.22 220 / 0.1)",
              border: "1px solid oklch(0.65 0.22 220 / 0.3)",
              color: "oklch(0.72 0.25 215)",
            }}
          >
            App Built: February 27, 2027
          </span>
          <motion.span
            className="text-xs font-mono px-3 py-1 rounded font-bold"
            style={{
              background: "oklch(0.72 0.18 55 / 0.12)",
              border: "1px solid oklch(0.72 0.18 55 / 0.4)",
              color: "oklch(0.80 0.18 55)",
            }}
            animate={{ opacity: [1, 0.6, 1] }}
            transition={{ duration: 2.5, repeat: Number.POSITIVE_INFINITY }}
          >
            at/Bt/ct/d — HIGH TOP ADVANCE CLASS
          </motion.span>
        </div>

        {/* Now playing display */}
        {trackName && (
          <div className="mt-3 flex items-center justify-center gap-2">
            <div className="w-2 h-2 rounded-full bg-green-signal animate-pulse" />
            <span className="text-sm font-mono text-electric-blue-bright/80 truncate max-w-xs">
              {trackName}
            </span>
          </div>
        )}
      </motion.div>
    </header>
  );
}

// ─── 2. BATTERY SYSTEM PANEL ──────────────────────────────────────────────────
function BatteryPanel({
  batteryPct,
  isCharging,
}: {
  batteryPct: number;
  isCharging: boolean;
}) {
  const isReady = batteryPct >= 100;

  return (
    <Panel variant={isReady ? "green" : "amber"}>
      <PanelHeader
        icon={<Battery className="w-4 h-4" />}
        title="800,000 WATT TITANIUM BATTERY"
        variant={isReady ? "green" : "amber"}
        badge={
          <motion.span
            className="text-[9px] font-mono font-bold px-2 py-0.5 rounded"
            style={{
              background: isReady
                ? "oklch(0.72 0.18 145 / 0.2)"
                : "oklch(0.72 0.18 55 / 0.2)",
              border: `1px solid ${isReady ? "oklch(0.72 0.18 145 / 0.5)" : "oklch(0.72 0.18 55 / 0.5)"}`,
              color: isReady ? "oklch(0.80 0.18 145)" : "oklch(0.80 0.18 55)",
            }}
            animate={isCharging && !isReady ? { opacity: [1, 0.4, 1] } : {}}
            transition={{ duration: 0.8, repeat: Number.POSITIVE_INFINITY }}
          >
            {isReady ? "BATTERY READY" : isCharging ? "CHARGING..." : "STANDBY"}
          </motion.span>
        }
      />
      <div className="p-4 space-y-3">
        {/* Capacity label */}
        <div className="text-center">
          <div
            className="text-2xl font-display font-black tracking-widest"
            style={{
              color: isReady ? "oklch(0.80 0.18 145)" : "oklch(0.80 0.18 55)",
              textShadow: `0 0 20px ${isReady ? "oklch(0.72 0.18 145 / 0.6)" : "oklch(0.72 0.18 55 / 0.6)"}`,
            }}
          >
            800,000 WATTS
          </div>
          <div className="text-[10px] font-mono text-muted-foreground tracking-widest">
            TITANIUM POWER — BIG HUGE LARGE BATTERY
          </div>
        </div>

        {/* Thunder charger label */}
        <div className="flex items-center justify-center gap-2">
          {[0, 1, 2].map((i) => (
            <motion.span
              key={i}
              className="text-amber-hot text-base"
              animate={
                isCharging && !isReady
                  ? { opacity: [0.2, 1, 0.2], y: [0, -3, 0] }
                  : {}
              }
              transition={{
                duration: 0.6,
                repeat: Number.POSITIVE_INFINITY,
                delay: i * 0.2,
              }}
            >
              ⚡
            </motion.span>
          ))}
          <span className="text-[10px] font-mono font-bold text-amber-hot tracking-widest">
            30 THUNDERS 200,000 CHARGER
          </span>
          {[0, 1, 2].map((i) => (
            <motion.span
              key={`r${i}`}
              className="text-amber-hot text-base"
              animate={
                isCharging && !isReady
                  ? { opacity: [0.2, 1, 0.2], y: [0, -3, 0] }
                  : {}
              }
              transition={{
                duration: 0.6,
                repeat: Number.POSITIVE_INFINITY,
                delay: 0.3 + i * 0.2,
              }}
            >
              ⚡
            </motion.span>
          ))}
        </div>

        {/* Battery bar */}
        <div className="relative">
          <div className="h-8 rounded-md bg-navy-deep border border-electric-blue/20 overflow-hidden relative">
            <motion.div
              className="h-full rounded-md"
              style={{
                width: `${batteryPct}%`,
                background: isReady
                  ? "linear-gradient(90deg, oklch(0.55 0.2 145), oklch(0.72 0.18 145))"
                  : "linear-gradient(90deg, oklch(0.55 0.18 55), oklch(0.72 0.18 55))",
                boxShadow: `0 0 14px ${isReady ? "oklch(0.72 0.18 145 / 0.6)" : "oklch(0.72 0.18 55 / 0.6)"}`,
                transition: "width 0.1s linear",
              }}
              animate={isCharging && !isReady ? { opacity: [1, 0.75, 1] } : {}}
              transition={{ duration: 0.5, repeat: Number.POSITIVE_INFINITY }}
            />
            {/* Segment lines */}
            {[20, 40, 60, 80].map((pct) => (
              <div
                key={pct}
                className="absolute top-0 bottom-0 w-px bg-navy-mid/50"
                style={{ left: `${pct}%` }}
              />
            ))}
          </div>
          {/* Battery nub */}
          <div className="absolute right-0 top-1/2 -translate-y-1/2 translate-x-1.5 w-2 h-4 rounded-r bg-electric-blue/30" />
        </div>

        {/* Percentage display */}
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="bg-navy-deep rounded p-2 border border-electric-blue/10">
            <motion.div
              className="text-2xl font-mono font-black"
              style={{
                color: isReady ? "oklch(0.80 0.18 145)" : "oklch(0.80 0.18 55)",
              }}
              animate={isCharging && !isReady ? { opacity: [1, 0.7, 1] } : {}}
              transition={{ duration: 0.4, repeat: Number.POSITIVE_INFINITY }}
            >
              {Math.round(batteryPct)}%
            </motion.div>
            <div className="text-[9px] font-mono text-muted-foreground">
              CHARGE
            </div>
          </div>
          <div className="bg-navy-deep rounded p-2 border border-electric-blue/10">
            <div className="text-lg font-mono font-black neon-blue">120 dB</div>
            <div className="text-[9px] font-mono text-muted-foreground">
              POWERS
            </div>
          </div>
          <div className="bg-navy-deep rounded p-2 border border-electric-blue/10">
            <div className="text-lg font-mono font-black neon-amber">20s</div>
            <div className="text-[9px] font-mono text-muted-foreground">
              CHARGE TIME
            </div>
          </div>
        </div>

        {/* Info rows */}
        <div className="space-y-1 text-[9px] font-mono tracking-widest">
          <div className="flex items-center justify-between bg-navy-deep rounded px-3 py-1.5 border border-electric-blue/10">
            <span className="text-muted-foreground">
              BATTERY IN CHARGE OF POWER
            </span>
            <span className="text-green-signal font-bold">✓ ACTIVE</span>
          </div>
          <div className="flex items-center justify-between bg-navy-deep rounded px-3 py-1.5 border border-electric-blue/10">
            <span className="text-muted-foreground">
              BATTERY IN CHARGE OF FILE
            </span>
            <span className="text-green-signal font-bold">✓ ACTIVE</span>
          </div>
          <div className="flex items-center justify-between bg-navy-deep rounded px-3 py-1.5 border border-electric-blue/10">
            <span className="text-muted-foreground">
              BATTERY POWERS THE dB AT 120
            </span>
            <span className="neon-blue font-bold">120 dB</span>
          </div>
        </div>

        {!isReady && (
          <motion.div
            className="text-center text-[11px] font-mono font-black tracking-widest"
            style={{ color: "oklch(0.80 0.18 55)" }}
            animate={{ opacity: [1, 0.3, 1] }}
            transition={{ duration: 0.8, repeat: Number.POSITIVE_INFINITY }}
          >
            🔒 MUSIC LOCKED — BATTERY MUST CHARGE FIRST
          </motion.div>
        )}
        {isReady && (
          <motion.div
            className="text-center text-[11px] font-mono font-black tracking-widest neon-green"
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
          >
            ✅ BATTERY CHARGED — SYSTEM READY
          </motion.div>
        )}
      </div>
    </Panel>
  );
}

// ─── 3. PROCESSOR PANEL ───────────────────────────────────────────────────────
const CORE_IDS = [
  "c01",
  "c02",
  "c03",
  "c04",
  "c05",
  "c06",
  "c07",
  "c08",
  "c09",
  "c10",
  "c11",
  "c12",
  "c13",
  "c14",
  "c15",
  "c16",
  "c17",
  "c18",
  "c19",
  "c20",
] as const;

function ProcessorPanel({ superPower }: { superPower: boolean }) {
  const [activeCores, setActiveCores] = useState<boolean[]>(
    Array(20).fill(true),
  );

  useEffect(() => {
    const id = setInterval(() => {
      setActiveCores(
        Array.from({ length: 20 }, () => {
          if (superPower) return true;
          return Math.random() > 0.05;
        }),
      );
    }, 600);
    return () => clearInterval(id);
  }, [superPower]);

  return (
    <Panel>
      <PanelHeader
        icon={<Cpu className="w-4 h-4" />}
        title="20 CORE PROCESSOR — #1 WORLDWIDE"
      />
      <div className="p-4 space-y-3">
        <div className="text-center space-y-1">
          <div className="text-[11px] font-mono font-bold tracking-widest neon-blue">
            at/B/ct/d — NOT YOUR STANDARD — MORE SUPER
          </div>
          <div className="text-[10px] font-mono text-amber-hot tracking-widest">
            12 VOLT — BEST PROCESSOR WORLDWIDE
          </div>
        </div>

        {/* 20 Core grid */}
        <div className="grid grid-cols-10 gap-1.5">
          {activeCores.map((active, i) => (
            <motion.div
              key={CORE_IDS[i]}
              className="flex flex-col items-center gap-0.5"
              animate={active && superPower ? { scale: [1, 1.15, 1] } : {}}
              transition={{
                duration: 0.6,
                repeat: Number.POSITIVE_INFINITY,
                delay: i * 0.04,
              }}
            >
              <div
                className="w-5 h-5 rounded flex items-center justify-center text-[7px] font-mono font-bold"
                style={{
                  background: active
                    ? superPower
                      ? "oklch(0.65 0.2 55 / 0.3)"
                      : "oklch(0.65 0.22 220 / 0.2)"
                    : "oklch(0.12 0.02 255)",
                  border: `1px solid ${active ? (superPower ? "oklch(0.72 0.18 55 / 0.6)" : "oklch(0.65 0.22 220 / 0.5)") : "oklch(0.20 0.02 255)"}`,
                  boxShadow: active
                    ? superPower
                      ? "0 0 6px oklch(0.72 0.18 55 / 0.4)"
                      : "0 0 5px oklch(0.65 0.22 220 / 0.35)"
                    : "none",
                  color: active
                    ? superPower
                      ? "oklch(0.80 0.18 55)"
                      : "oklch(0.72 0.25 215)"
                    : "oklch(0.35 0.015 255)",
                }}
              >
                {i + 1}
              </div>
            </motion.div>
          ))}
        </div>

        {/* Spec rows */}
        <div className="grid grid-cols-2 gap-1.5 text-[9px] font-mono">
          {[
            ["BIG GRANT FPGA", "ACTIVE"],
            ["CPU BOOSTER SIGNAL STIMULATOR", "LIVE"],
            ["SPECIAL GENERATOR + DEVICE PLUG-IN", "READY"],
            ["30 THUNDERS — ALREADY IN SYSTEM", "LOCKED IN"],
          ].map(([label, val]) => (
            <div
              key={label}
              className="bg-navy-deep rounded px-2 py-1.5 border border-electric-blue/10 flex flex-col gap-0.5"
            >
              <span className="text-muted-foreground leading-tight">
                {label}
              </span>
              <span className="text-green-signal font-bold">{val}</span>
            </div>
          ))}
        </div>
      </div>
    </Panel>
  );
}

// ─── 4. 20 SMART CHIPS PANEL ──────────────────────────────────────────────────
const CHIP_NAMES = [
  "ALPHA",
  "BETA",
  "GAMMA",
  "DELTA",
  "EPSILON",
  "ZETA",
  "ETA",
  "THETA",
  "IOTA",
  "KAPPA",
  "LAMBDA",
  "MU",
  "NU",
  "XI",
  "OMICRON",
  "PI",
  "RHO",
  "SIGMA",
  "TAU",
  "UPSILON",
];

function SmartChipCard({ index }: { index: number }) {
  const isStorage = index >= 10;
  const [pulse, setPulse] = useState(true);

  useEffect(() => {
    const id = setInterval(() => setPulse((p) => !p), 700 + index * 55);
    return () => clearInterval(id);
  }, [index]);

  return (
    <div
      className="rounded p-1.5 border text-[8px] font-mono space-y-0.5"
      style={{
        background: "oklch(0.09 0.02 255)",
        borderColor: isStorage
          ? "oklch(0.72 0.18 55 / 0.3)"
          : "oklch(0.65 0.22 220 / 0.3)",
        boxShadow: `0 0 5px ${isStorage ? "oklch(0.72 0.18 55 / 0.1)" : "oklch(0.65 0.22 220 / 0.1)"}`,
      }}
    >
      <div className="flex items-center justify-between">
        <span
          className="font-bold"
          style={{
            color: isStorage ? "oklch(0.80 0.18 55)" : "oklch(0.72 0.25 215)",
          }}
        >
          C-{String(index + 1).padStart(2, "0")}
        </span>
        <div
          className="w-1.5 h-1.5 rounded-full"
          style={{
            background: pulse
              ? isStorage
                ? "oklch(0.72 0.18 55)"
                : "oklch(0.72 0.18 145)"
              : "oklch(0.30 0.08 255)",
            boxShadow: pulse
              ? `0 0 4px ${isStorage ? "oklch(0.72 0.18 55)" : "oklch(0.72 0.18 145)"}`
              : "none",
          }}
        />
      </div>
      <div className="text-muted-foreground leading-tight">
        {isStorage ? "STORAGE" : "MONITOR"}
      </div>
      <div
        className="text-[7px] leading-tight"
        style={{
          color: isStorage ? "oklch(0.65 0.14 55)" : "oklch(0.60 0.14 220)",
        }}
      >
        {isStorage ? "HEAL/RESTORE" : "BOOST/CTRL"}
      </div>
    </div>
  );
}

function SmartChipsPanel() {
  return (
    <Panel>
      <PanelHeader
        icon={<Cpu className="w-4 h-4" />}
        title="20 SMART CHIPS — CLEAN SOUND CONTROL"
      />
      <div className="p-3 space-y-3">
        <div className="grid grid-cols-4 gap-2 text-[9px] font-mono text-center">
          {[
            { label: "ANTI-LAG", val: "ZERO", color: "oklch(0.72 0.18 145)" },
            { label: "ANTI-CLIP", val: "ZERO", color: "oklch(0.72 0.18 145)" },
            {
              label: "ANTI-STUTTER",
              val: "ZERO",
              color: "oklch(0.72 0.18 145)",
            },
            {
              label: "ZERO NOISE",
              val: "✓ CLEAN",
              color: "oklch(0.72 0.18 145)",
            },
          ].map(({ label, val, color }) => (
            <div
              key={label}
              className="bg-navy-deep rounded py-1.5 border border-green-signal/20"
            >
              <div className="font-bold" style={{ color }}>
                {val}
              </div>
              <div className="text-muted-foreground mt-0.5">{label}</div>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-5 gap-1">
          {CHIP_NAMES.map((_, i) => (
            <SmartChipCard key={CHIP_NAMES[i]} index={i} />
          ))}
        </div>

        <div className="grid grid-cols-3 gap-2 text-[9px] font-mono text-center">
          <div className="bg-navy-deep rounded py-1.5 border border-electric-blue/10">
            <div className="neon-blue font-bold">90,000–90,000</div>
            <div className="text-muted-foreground">STAB RANGE</div>
          </div>
          <div className="bg-navy-deep rounded py-1.5 border border-electric-blue/10">
            <div className="neon-amber font-bold">CORRECTS</div>
            <div className="text-muted-foreground">NOT LIMITS</div>
          </div>
          <div className="bg-navy-deep rounded py-1.5 border border-electric-blue/10">
            <div className="neon-blue font-bold">80hz</div>
            <div className="text-muted-foreground">FREQ BASE</div>
          </div>
        </div>

        <div className="text-center text-[9px] font-mono text-muted-foreground tracking-widest">
          EACH CHIP: at/Bt/ct/d — HIGH TOP ADVANCE — OWN BUILT-IN CONTROL
        </div>
        <div className="text-center text-[9px] font-mono font-bold tracking-widest text-amber-hot">
          INTELLIGENT AMP — CORRECTS NOT LIMITS
        </div>
      </div>
    </Panel>
  );
}

// ─── 5. DA BEA STABILIZER PANEL ───────────────────────────────────────────────
function DaBeaStabilizerPanel({ superPower }: { superPower: boolean }) {
  const [corrVal, setCorrVal] = useState(850000);

  useEffect(() => {
    const id = setInterval(() => {
      setCorrVal(800000 + Math.floor(Math.random() * 100000));
    }, 500);
    return () => clearInterval(id);
  }, []);

  return (
    <Panel variant="green">
      <PanelHeader
        icon={<Shield className="w-4 h-4" />}
        title="DA BEA STABILIZER — MUSIC CORRECTION"
        variant="green"
      />
      <div className="p-4 space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <div className="text-center bg-navy-deep rounded p-3 border border-green-signal/15">
            <motion.div
              className="text-lg font-mono font-black neon-amber"
              animate={{ opacity: [1, 0.7, 1] }}
              transition={{ duration: 0.4, repeat: Number.POSITIVE_INFINITY }}
            >
              {corrVal.toLocaleString()}
            </motion.div>
            <div className="text-[9px] font-mono text-muted-foreground mt-0.5">
              CORRECTION VALUE
            </div>
          </div>
          <div className="text-center bg-navy-deep rounded p-3 border border-green-signal/15">
            <div className="text-sm font-mono font-black">
              <span className="neon-blue">800,000</span>
              <span className="text-muted-foreground mx-1">–</span>
              <span className="neon-blue">900,000</span>
            </div>
            <div className="text-[9px] font-mono text-muted-foreground mt-0.5">
              FULL RANGE
            </div>
          </div>
        </div>

        {/* Always-running indicator */}
        <div className="flex items-center gap-2 bg-navy-deep rounded p-2 border border-green-signal/15">
          <motion.div
            className="w-2.5 h-2.5 rounded-full bg-green-signal shrink-0"
            animate={{ scale: [1, 1.4, 1], opacity: [1, 0.5, 1] }}
            transition={{ duration: 1, repeat: Number.POSITIVE_INFINITY }}
          />
          <span className="text-[10px] font-mono font-bold text-green-signal tracking-widest">
            BEAT STABILIZER: ALWAYS RUNNING — NEVER STOPS
          </span>
        </div>

        {/* Animated correction waveform */}
        <div
          className="rounded p-2 overflow-hidden"
          style={{
            background: "oklch(0.08 0.018 255)",
            border: "1px solid oklch(0.72 0.18 145 / 0.2)",
          }}
        >
          <svg
            width="100%"
            height="44"
            viewBox="0 0 300 44"
            preserveAspectRatio="none"
            aria-label="Stabilizer correction waveform"
          >
            <title>Stabilizer correction waveform</title>
            <motion.path
              d="M0,22 Q15,5 30,22 Q45,39 60,22 Q75,5 90,22 Q105,39 120,22 Q135,5 150,22 Q165,39 180,22 Q195,5 210,22 Q225,39 240,22 Q255,5 270,22 Q285,39 300,22"
              fill="none"
              stroke="oklch(0.72 0.18 145)"
              strokeWidth="2"
              animate={{
                d: [
                  "M0,22 Q15,5 30,22 Q45,39 60,22 Q75,5 90,22 Q105,39 120,22 Q135,5 150,22 Q165,39 180,22 Q195,5 210,22 Q225,39 240,22 Q255,5 270,22 Q285,39 300,22",
                  "M0,22 Q15,39 30,22 Q45,5 60,22 Q75,39 90,22 Q105,5 120,22 Q135,39 150,22 Q165,5 180,22 Q195,39 210,22 Q225,5 240,22 Q255,39 270,22 Q285,5 300,22",
                ],
              }}
              transition={{
                duration: 1.2,
                repeat: Number.POSITIVE_INFINITY,
                repeatType: "mirror",
                ease: "easeInOut",
              }}
              style={{
                filter: "drop-shadow(0 0 4px oklch(0.72 0.18 145 / 0.7))",
              }}
            />
          </svg>
        </div>

        <div className="space-y-1 text-[9px] font-mono">
          {[
            ["80hz — DROP LOW / GO HIGH", "neon-blue"],
            [
              "AUTOMATIC FREQUENCY CONTROL — ADJUSTED TO ALL SONGS",
              "text-green-signal",
            ],
            ["INTELLIGENT AMP — DOES NOT LIMIT — CORRECTS", "neon-amber"],
          ].map(([text, cls]) => (
            <div
              key={text}
              className={`text-center font-bold tracking-widest ${cls}`}
            >
              {text}
            </div>
          ))}
        </div>

        <AnimatePresence>
          {superPower && (
            <motion.div
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9 }}
              className="text-center text-[11px] font-mono font-black tracking-widest"
              style={{ color: "oklch(0.80 0.18 55)" }}
            >
              ⚡ FULL STABILIZER POWER ACTIVATED ⚡
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </Panel>
  );
}

// ─── 6. SUPER POWER MODE ──────────────────────────────────────────────────────
function SuperPowerPanel({
  enabled,
  onToggle,
}: {
  enabled: boolean;
  onToggle: (v: boolean) => void;
}) {
  return (
    <Panel variant={enabled ? "amber" : "blue"}>
      <PanelHeader
        icon={<Zap className="w-4 h-4" />}
        title="SUPER POWER MODE"
        variant={enabled ? "amber" : "blue"}
      />
      <div className="p-4 space-y-4">
        <div className="flex items-center justify-center gap-6">
          {/* Big toggle button */}
          <motion.button
            type="button"
            onClick={() => onToggle(!enabled)}
            className="relative w-28 h-14 rounded-full cursor-pointer focus:outline-none"
            style={{
              background: enabled
                ? "linear-gradient(135deg, oklch(0.72 0.18 55), oklch(0.58 0.16 45))"
                : "oklch(0.11 0.02 255)",
              border: `2px solid ${enabled ? "oklch(0.80 0.18 55)" : "oklch(0.22 0.025 255)"}`,
              boxShadow: enabled
                ? "0 0 50px oklch(0.72 0.18 55 / 0.8), 0 0 100px oklch(0.72 0.18 55 / 0.3)"
                : "none",
            }}
            animate={enabled ? { scale: [1, 1.02, 1] } : {}}
            transition={{ duration: 1.2, repeat: Number.POSITIVE_INFINITY }}
            whileTap={{ scale: 0.96 }}
          >
            <motion.div
              className="absolute top-1.5 w-10 h-10 rounded-full flex items-center justify-center"
              style={{
                background: enabled
                  ? "oklch(0.96 0.01 55)"
                  : "oklch(0.20 0.025 255)",
                boxShadow: enabled
                  ? "0 0 20px oklch(0.96 0.01 55 / 0.9)"
                  : "none",
              }}
              animate={{ left: enabled ? "calc(100% - 2.8rem)" : "0.375rem" }}
              transition={{ type: "spring", stiffness: 500, damping: 30 }}
            >
              <Zap
                className="w-5 h-5"
                style={{
                  color: enabled
                    ? "oklch(0.55 0.18 55)"
                    : "oklch(0.38 0.015 255)",
                }}
                fill={enabled ? "oklch(0.55 0.18 55)" : "none"}
              />
            </motion.div>
          </motion.button>

          {/* Switch */}
          <div className="flex flex-col items-center gap-2">
            <Switch
              checked={enabled}
              onCheckedChange={onToggle}
              className="scale-125"
            />
            <span className="text-[9px] font-mono text-muted-foreground">
              SWITCH
            </span>
          </div>
        </div>

        {/* Status display */}
        <div className="text-center">
          <motion.div
            className="text-xl font-display font-black tracking-widest"
            style={{
              color: enabled ? "oklch(0.85 0.18 55)" : "oklch(0.45 0.018 255)",
              textShadow: enabled
                ? "0 0 25px oklch(0.72 0.18 55 / 0.9)"
                : "none",
            }}
            animate={enabled ? { opacity: [1, 0.8, 1] } : {}}
            transition={{ duration: 0.8, repeat: Number.POSITIVE_INFINITY }}
          >
            {enabled
              ? "SUPER POWER MODE — ACTIVE — 120 dB"
              : "SUPER POWER MODE — OFF"}
          </motion.div>
        </div>

        <div className="text-center text-[10px] font-mono font-bold tracking-widest text-muted-foreground">
          BATTERY + PROCESSOR = MAXIMUM SUPER POWER
        </div>

        <AnimatePresence>
          {enabled && (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              className="grid grid-cols-2 gap-2"
            >
              {[
                ["30 THUNDERS", "ACTIVE"],
                ["20 CORES", "ENGAGED"],
                ["BATTERY LINKED", "PROCESSOR"],
                ["FULL STAB POWER", "ON"],
              ].map(([label, val]) => (
                <motion.div
                  key={label}
                  className="flex items-center justify-between bg-amber-hot/10 rounded p-2 border border-amber-hot/30"
                  animate={{ opacity: [1, 0.5, 1] }}
                  transition={{
                    duration: 0.9,
                    repeat: Number.POSITIVE_INFINITY,
                    delay: Math.random() * 0.5,
                  }}
                >
                  <span className="text-[9px] font-mono text-amber-hot">
                    {label}
                  </span>
                  <span className="text-[9px] font-mono font-bold neon-amber">
                    {val}
                  </span>
                </motion.div>
              ))}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </Panel>
  );
}

// ─── 7. MUSIC PLAYER + FILE PICKER ────────────────────────────────────────────
function formatTime(s: number): string {
  if (!Number.isFinite(s) || Number.isNaN(s)) return "0:00";
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${sec.toString().padStart(2, "0")}`;
}

function MusicPlayerPanel({
  batteryReady,
  fileName,
  audioLoaded,
  isPlaying,
  currentTime,
  duration,
  onFileSelect,
  onPlay,
  onPause,
  onStop,
}: {
  batteryReady: boolean;
  fileName: string | null;
  audioLoaded: boolean;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  onFileSelect: (file: File) => void;
  onPlay: () => void;
  onPause: () => void;
  onStop: () => void;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const progressPct = duration > 0 ? (currentTime / duration) * 100 : 0;

  return (
    <Panel>
      <PanelHeader
        icon={<Music className="w-4 h-4" />}
        title="WINDOW PLAYER EQUALIZER — DJ MIXER PLAYER"
      />
      <div className="p-4 space-y-4">
        {/* Hidden file input */}
        <input
          ref={fileInputRef}
          type="file"
          accept="audio/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) {
              onFileSelect(file);
              e.target.value = "";
            }
          }}
        />

        {/* Locked overlay when battery not ready */}
        {!batteryReady ? (
          <motion.div
            className="rounded-lg py-8 px-4 text-center space-y-3"
            style={{
              background: "oklch(0.10 0.02 255)",
              border: "2px solid oklch(0.72 0.18 55 / 0.4)",
            }}
            animate={{
              borderColor: [
                "oklch(0.72 0.18 55 / 0.3)",
                "oklch(0.72 0.18 55 / 0.7)",
                "oklch(0.72 0.18 55 / 0.3)",
              ],
            }}
            transition={{ duration: 1, repeat: Number.POSITIVE_INFINITY }}
          >
            <div className="text-4xl">🔋</div>
            <div
              className="text-base font-display font-black tracking-widest"
              style={{ color: "oklch(0.80 0.18 55)" }}
            >
              BATTERY MUST CHARGE FIRST
            </div>
            <div className="text-[10px] font-mono text-muted-foreground">
              Music unlocks when battery reaches 100%
            </div>
          </motion.div>
        ) : (
          <>
            {/* File open button */}
            <motion.button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="w-full py-4 rounded-lg font-display font-black text-sm tracking-widest uppercase cursor-pointer relative overflow-hidden"
              style={{
                background:
                  "linear-gradient(135deg, oklch(0.16 0.04 255), oklch(0.12 0.03 255))",
                border: "2px solid oklch(0.65 0.22 220 / 0.55)",
                color: "oklch(0.88 0.25 215)",
                boxShadow: "0 0 25px oklch(0.65 0.22 220 / 0.2)",
              }}
              whileHover={{
                scale: 1.01,
                boxShadow: "0 0 40px oklch(0.65 0.22 220 / 0.4)",
              }}
              whileTap={{ scale: 0.98 }}
            >
              <motion.div
                className="absolute inset-0 pointer-events-none"
                style={{
                  background:
                    "linear-gradient(105deg, transparent 30%, oklch(0.65 0.22 220 / 0.1) 50%, transparent 70%)",
                }}
                animate={{ x: ["-100%", "200%"] }}
                transition={{
                  duration: 2.5,
                  repeat: Number.POSITIVE_INFINITY,
                  ease: "linear",
                  repeatDelay: 1,
                }}
              />
              <div className="flex items-center justify-center gap-3 relative z-10">
                <FolderOpen className="w-5 h-5" />
                <span>OPEN FILE / LOAD MUSIC FROM DEVICE</span>
              </div>
            </motion.button>

            {/* File name */}
            <div
              className="rounded p-3 flex items-center gap-3"
              style={{
                background: "oklch(0.09 0.018 255)",
                border: `1px solid ${audioLoaded ? "oklch(0.65 0.22 220 / 0.4)" : "oklch(0.18 0.02 255)"}`,
              }}
            >
              <div
                className="w-2.5 h-2.5 rounded-full shrink-0"
                style={{
                  background: audioLoaded
                    ? "oklch(0.72 0.18 145)"
                    : "oklch(0.28 0.015 255)",
                  boxShadow: audioLoaded
                    ? "0 0 8px oklch(0.72 0.18 145 / 0.8)"
                    : "none",
                }}
              />
              {audioLoaded && fileName ? (
                <span className="text-sm font-mono text-electric-blue-bright truncate">
                  {fileName}
                </span>
              ) : (
                <span className="text-sm font-mono text-muted-foreground/50 tracking-widest">
                  NO FILE LOADED — SELECT MUSIC TO PLAY
                </span>
              )}
              {audioLoaded && duration > 0 && (
                <span className="ml-auto text-[10px] font-mono text-muted-foreground shrink-0">
                  {formatTime(duration)}
                </span>
              )}
            </div>

            {/* Playback controls */}
            {audioLoaded && (
              <div className="space-y-3">
                {/* Time */}
                <div className="flex justify-between text-[11px] font-mono">
                  <span className="neon-blue">{formatTime(currentTime)}</span>
                  <motion.span
                    className="text-muted-foreground"
                    animate={isPlaying ? { opacity: [1, 0.4, 1] } : {}}
                    transition={{
                      duration: 1,
                      repeat: Number.POSITIVE_INFINITY,
                    }}
                  >
                    {isPlaying ? "▶ LIVE" : "◼ STOPPED"}
                  </motion.span>
                  <span className="text-muted-foreground">
                    {formatTime(duration)}
                  </span>
                </div>

                {/* Progress bar */}
                <div
                  className="relative h-2.5 rounded overflow-hidden cursor-pointer"
                  style={{
                    background: "oklch(0.12 0.02 255)",
                    border: "1px solid oklch(0.65 0.22 220 / 0.15)",
                  }}
                >
                  <div
                    className="absolute top-0 left-0 h-full rounded"
                    style={{
                      width: `${progressPct}%`,
                      background:
                        "linear-gradient(90deg, oklch(0.55 0.22 220), oklch(0.72 0.25 215))",
                      boxShadow: "0 0 8px oklch(0.65 0.22 220 / 0.6)",
                      transition: "width 0.1s linear",
                    }}
                  />
                </div>

                {/* Controls */}
                <div className="flex items-center justify-center gap-4">
                  {/* Play */}
                  <motion.button
                    type="button"
                    onClick={onPlay}
                    disabled={isPlaying}
                    className="w-12 h-12 rounded-full flex items-center justify-center disabled:opacity-40 cursor-pointer"
                    style={{
                      background: "oklch(0.65 0.22 220 / 0.15)",
                      border: "2px solid oklch(0.65 0.22 220 / 0.5)",
                      color: "oklch(0.85 0.25 215)",
                    }}
                    whileHover={{
                      scale: 1.1,
                      background: "oklch(0.65 0.22 220 / 0.3)",
                    }}
                    whileTap={{ scale: 0.95 }}
                  >
                    <span className="text-lg">▶</span>
                  </motion.button>

                  {/* Pause */}
                  <motion.button
                    type="button"
                    onClick={onPause}
                    disabled={!isPlaying}
                    className="w-12 h-12 rounded-full flex items-center justify-center disabled:opacity-40 cursor-pointer"
                    style={{
                      background: "oklch(0.72 0.18 55 / 0.15)",
                      border: "2px solid oklch(0.72 0.18 55 / 0.5)",
                      color: "oklch(0.85 0.18 55)",
                    }}
                    whileHover={{ scale: 1.1 }}
                    whileTap={{ scale: 0.95 }}
                  >
                    <span className="text-lg">⏸</span>
                  </motion.button>

                  {/* Stop */}
                  <motion.button
                    type="button"
                    onClick={onStop}
                    className="w-12 h-12 rounded-full flex items-center justify-center cursor-pointer"
                    style={{
                      background: "oklch(0.62 0.22 25 / 0.15)",
                      border: "2px solid oklch(0.62 0.22 25 / 0.5)",
                      color: "oklch(0.80 0.22 25)",
                    }}
                    whileHover={{ scale: 1.1 }}
                    whileTap={{ scale: 0.95 }}
                  >
                    <span className="text-lg">⏹</span>
                  </motion.button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </Panel>
  );
}

// ─── 8. VOLUME & BOOSTER ──────────────────────────────────────────────────────
function VolumeBoosterPanel({
  volume,
  booster,
  onVolumeChange,
  onBoosterChange,
}: {
  volume: number;
  booster: number;
  onVolumeChange: (v: number) => void;
  onBoosterChange: (v: number) => void;
}) {
  const dbOut =
    volume > 0
      ? Math.round(
          10 * Math.log10((booster / 1000) * (volume / 100) * 1000 + 1) + 60,
        )
      : 0;

  return (
    <Panel>
      <PanelHeader
        icon={<Volume2 className="w-4 h-4" />}
        title="VOLUME & BOOSTER CONTROLS"
      />
      <div className="p-4 space-y-4">
        {/* Booster */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-mono font-bold text-amber-hot tracking-widest">
              1000 WATT LOUD BOOSTER
            </span>
            <span className="text-xl font-mono font-black neon-amber">
              {booster}W
            </span>
          </div>
          <Slider
            value={[booster]}
            onValueChange={(v) => onBoosterChange(v[0])}
            min={0}
            max={1000}
            step={10}
          />
          <div className="flex justify-between text-[9px] font-mono text-muted-foreground">
            <span>0W</span>
            <span>500W</span>
            <span>1000W</span>
          </div>
        </div>

        {/* Volume */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-mono font-bold text-electric-blue-bright tracking-widest">
              100 WATT VOLUME CONTROL
            </span>
            <span className="text-xl font-mono font-black neon-blue">
              {volume}
            </span>
          </div>
          <Slider
            value={[volume]}
            onValueChange={(v) => onVolumeChange(v[0])}
            min={0}
            max={100}
            step={1}
          />
          <div className="text-[9px] font-mono text-green-signal text-center font-bold">
            I CONTROL MY VOLUME — DOES NOT LIMIT MUSIC
          </div>
        </div>

        {/* dB meter */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-mono text-muted-foreground tracking-widest">
              SYSTEM OUTPUT
            </span>
            <motion.span
              className="text-2xl font-mono font-black neon-amber"
              animate={{ opacity: [1, 0.8, 1] }}
              transition={{ duration: 0.3, repeat: Number.POSITIVE_INFINITY }}
            >
              {dbOut} dB
            </motion.span>
          </div>
          {/* Level bar segments */}
          <div className="flex gap-0.5 h-3">
            {Array.from({ length: 24 }, (_, i) => {
              const segId = `vol-seg-${i}`;
              return (
                <div
                  key={segId}
                  className="flex-1 rounded-sm transition-all duration-75"
                  style={{
                    background:
                      i < (volume / 100) * 24
                        ? i > 20
                          ? "oklch(0.62 0.22 25)"
                          : i > 16
                            ? "oklch(0.72 0.18 55)"
                            : "oklch(0.65 0.22 220)"
                        : "oklch(0.13 0.02 255)",
                  }}
                />
              );
            })}
          </div>
        </div>
      </div>
    </Panel>
  );
}

// ─── 9. EQUALIZER / DJ MIXER ──────────────────────────────────────────────────
function EqualizerPanel({
  eqBands,
  onEqChange,
}: {
  eqBands: number[];
  onEqChange: (index: number, value: number) => void;
}) {
  const colors = [
    "oklch(0.65 0.22 220)",
    "oklch(0.67 0.22 210)",
    "oklch(0.68 0.22 200)",
    "oklch(0.68 0.20 190)",
    "oklch(0.68 0.20 180)",
    "oklch(0.70 0.18 160)",
    "oklch(0.70 0.18 140)",
    "oklch(0.72 0.18 95)",
    "oklch(0.72 0.18 75)",
    "oklch(0.72 0.18 55)",
  ];

  return (
    <Panel>
      <PanelHeader
        icon={<Music2 className="w-4 h-4" />}
        title="10-BAND EQUALIZER — DJ MIXER PLAYER"
      />
      <div className="p-4 space-y-3">
        <div className="text-center text-[9px] font-mono text-amber-hot tracking-widest font-bold">
          BASS SPECIAL CHANGE LAW 80hz — DROP LOW BUT GO SERIOUSLY HIGH
        </div>
        <div className="flex gap-2 justify-center items-end">
          {eqBands.map((val, i) => (
            <div
              key={EQ_FREQ_LABELS[i]}
              className="flex flex-col items-center gap-1.5"
            >
              {/* Visual bar */}
              <div
                className="relative w-7 rounded overflow-hidden flex items-end"
                style={{
                  height: "100px",
                  background: "oklch(0.09 0.018 255)",
                  border: `1px solid ${colors[i]}30`,
                }}
              >
                <div
                  className="w-full rounded"
                  style={{
                    height: `${val}%`,
                    background: `linear-gradient(180deg, ${colors[i]}, ${colors[i]}88)`,
                    boxShadow: `0 0 8px ${colors[i]}66`,
                    transition: "height 0.1s",
                  }}
                />
              </div>
              {/* Vertical range input */}
              <input
                type="range"
                min={0}
                max={100}
                value={val}
                onChange={(e) => onEqChange(i, Number(e.target.value))}
                className="cursor-pointer"
                style={{
                  writingMode: "vertical-lr",
                  direction: "rtl",
                  width: "20px",
                  height: "80px",
                  appearance:
                    "slider-vertical" as React.CSSProperties["appearance"],
                }}
              />
              {/* Value */}
              <div
                className="text-[9px] font-mono font-bold text-center"
                style={{ color: colors[i] }}
              >
                {val}
              </div>
              {/* Label */}
              <div className="text-[8px] font-mono text-muted-foreground text-center w-8 leading-tight">
                {EQ_FREQ_LABELS[i]}
              </div>
            </div>
          ))}
        </div>
        {/* Presets */}
        <div className="flex gap-2 justify-center flex-wrap">
          {[
            {
              label: "BASS DROP",
              vals: [90, 80, 70, 50, 50, 50, 50, 40, 35, 30],
            },
            { label: "FLAT", vals: Array(10).fill(50) },
            {
              label: "HIGH BOOST",
              vals: [40, 40, 50, 55, 60, 70, 80, 85, 90, 95],
            },
            {
              label: "V-SHAPE",
              vals: [90, 75, 55, 45, 40, 45, 55, 70, 80, 90],
            },
          ].map(({ label, vals }) => (
            <button
              key={label}
              type="button"
              className="text-[9px] font-mono font-bold px-3 py-1 rounded cursor-pointer transition-all"
              style={{
                background: "oklch(0.65 0.22 220 / 0.12)",
                border: "1px solid oklch(0.65 0.22 220 / 0.35)",
                color: "oklch(0.72 0.25 215)",
              }}
              onClick={() => vals.forEach((v, i) => onEqChange(i, v))}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    </Panel>
  );
}

// ─── 10. MUSIC VISUALIZER ─────────────────────────────────────────────────────
function VisualizerPanel({
  getAnalyser,
  isPlaying,
  superPower,
  trackName,
}: {
  getAnalyser: () => AnalyserNode | null;
  isPlaying: boolean;
  superPower: boolean;
  trackName: string | null;
}) {
  return (
    <Panel>
      <PanelHeader
        icon={<Radio className="w-4 h-4" />}
        title="MUSIC LITERALLY MOVING — LIVE"
      />
      <div className="p-4 space-y-3">
        <div
          className="rounded overflow-hidden"
          style={{ border: "1px solid oklch(0.65 0.22 220 / 0.2)" }}
        >
          <AudioVisualizer
            getAnalyser={getAnalyser}
            isPlaying={isPlaying}
            superPower={superPower}
          />
        </div>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <motion.div
              className="w-2 h-2 rounded-full"
              style={{
                background: isPlaying
                  ? "oklch(0.72 0.18 145)"
                  : "oklch(0.35 0.015 255)",
              }}
              animate={
                isPlaying ? { scale: [1, 1.4, 1], opacity: [1, 0.5, 1] } : {}
              }
              transition={{ duration: 0.6, repeat: Number.POSITIVE_INFINITY }}
            />
            <span className="text-[10px] font-mono text-muted-foreground">
              {isPlaying ? (
                <motion.span
                  className="neon-blue"
                  animate={{ opacity: [1, 0.5, 1] }}
                  transition={{ duration: 1, repeat: Number.POSITIVE_INFINITY }}
                >
                  ▶ LIVE — FREQUENCY ANALYSIS ACTIVE
                </motion.span>
              ) : (
                "◼ IDLE — LOAD MUSIC TO VISUALIZE"
              )}
            </span>
          </div>
          {trackName && (
            <span className="text-[10px] font-mono text-electric-blue-bright/70 truncate max-w-[200px]">
              {trackName}
            </span>
          )}
        </div>
      </div>
    </Panel>
  );
}

// ─── 11. BLUETOOTH "SPEAKER BEFORE YOU BUY IT" ────────────────────────────────
function BluetoothSpeaker({
  label,
  isActive,
}: {
  label: string;
  isActive: boolean;
}) {
  return (
    <div className="flex flex-col items-center gap-2">
      {/* Signal rings */}
      <div className="relative">
        {isActive &&
          [0, 1, 2].map((i) => (
            <div
              key={`ring-${i}`}
              className="absolute inset-0 rounded-full border border-electric-blue/40 signal-ring"
              style={{ animationDelay: `${i * 0.5}s` }}
            />
          ))}
        <motion.div
          className="relative w-24 h-24 rounded-full flex items-center justify-center"
          style={{
            background:
              "radial-gradient(circle at 35% 35%, oklch(0.18 0.04 255), oklch(0.09 0.022 255))",
            border: "2px solid oklch(0.65 0.22 220 / 0.5)",
            boxShadow: isActive
              ? "0 0 30px oklch(0.65 0.22 220 / 0.5), inset 0 0 20px oklch(0.65 0.22 220 / 0.1)"
              : "none",
          }}
          animate={isActive ? { scale: [1, 1.03, 1] } : {}}
          transition={{
            duration: 0.9,
            repeat: Number.POSITIVE_INFINITY,
            ease: "easeInOut",
          }}
        >
          {[
            { size: 72, opacity: 0.3 },
            { size: 54, opacity: 0.45 },
            { size: 36, opacity: 0.6 },
            { size: 18, opacity: 0.75 },
          ].map(({ size, opacity }) => (
            <div
              key={`cone-${size}`}
              className="absolute rounded-full border"
              style={{
                width: `${size}px`,
                height: `${size}px`,
                borderColor: `oklch(0.65 0.22 220 / ${opacity})`,
              }}
            />
          ))}
          <div
            className="w-7 h-7 rounded-full z-10"
            style={{
              background:
                "radial-gradient(circle, oklch(0.65 0.22 220 / 0.9), oklch(0.40 0.15 220))",
              boxShadow: "0 0 10px oklch(0.65 0.22 220 / 0.7)",
            }}
          />
          <div className="absolute top-1.5 right-1.5">
            <Bluetooth className="w-3.5 h-3.5 text-electric-blue-bright/70" />
          </div>
        </motion.div>
      </div>
      <span className="text-[9px] font-mono font-bold text-electric-blue-bright/70 tracking-wider">
        {label}
      </span>
      <div className="flex items-center gap-1">
        <div
          className="w-1.5 h-1.5 rounded-full"
          style={{
            background: isActive
              ? "oklch(0.72 0.18 145)"
              : "oklch(0.30 0.015 255)",
            boxShadow: isActive ? "0 0 5px oklch(0.72 0.18 145 / 0.8)" : "none",
          }}
        />
        <span
          className="text-[8px] font-mono font-bold"
          style={{
            color: isActive ? "oklch(0.72 0.18 145)" : "oklch(0.38 0.015 255)",
          }}
        >
          {isActive ? "ACTIVE" : "STANDBY"}
        </span>
      </div>
    </div>
  );
}

function BluetoothPanel({
  isPlaying,
  volume,
  booster,
}: {
  isPlaying: boolean;
  volume: number;
  booster: number;
}) {
  const dbIntoSpeaker =
    volume > 0
      ? Math.round(
          10 * Math.log10((booster / 1000) * (volume / 100) * 1000 + 1) + 55,
        )
      : 0;
  const systemWatts = Math.round((booster / 1000) * (volume / 100) * 1000);

  return (
    <Panel>
      <PanelHeader
        icon={<Bluetooth className="w-4 h-4" />}
        title="SPEAKER BEFORE YOU BUY IT"
      />
      <div className="p-4 space-y-4">
        <div className="text-center text-[10px] font-mono text-amber-hot font-bold tracking-widest">
          SEE WHAT YOUR SYSTEM PUTS OUT BEFORE YOU BUY A SPEAKER
        </div>

        {/* Two speakers */}
        <div className="flex items-center justify-around py-2">
          <BluetoothSpeaker label="BT SPEAKER 1" isActive={isPlaying} />

          {/* Signal bridge */}
          <div className="flex flex-col items-center gap-1.5">
            {[0, 1, 2].map((i) => (
              <motion.div
                key={`btlink-${i}`}
                className="w-14 h-0.5 rounded"
                style={{ background: "oklch(0.65 0.22 220 / 0.5)" }}
                animate={
                  isPlaying ? { opacity: [0.2, 1, 0.2] } : { opacity: 0.2 }
                }
                transition={{
                  duration: 0.9,
                  repeat: Number.POSITIVE_INFINITY,
                  delay: i * 0.3,
                }}
              />
            ))}
            <div className="text-[8px] font-mono text-electric-blue-bright/50 tracking-wider mt-0.5">
              BT LINK
            </div>
          </div>

          <BluetoothSpeaker label="BT SPEAKER 2" isActive={isPlaying} />
        </div>

        {/* Readouts */}
        <div className="grid grid-cols-2 gap-2">
          <div className="bg-navy-deep rounded p-3 border border-electric-blue/10 text-center">
            <motion.div
              className="text-2xl font-mono font-black neon-blue"
              animate={isPlaying ? { opacity: [1, 0.8, 1] } : {}}
              transition={{ duration: 0.4, repeat: Number.POSITIVE_INFINITY }}
            >
              {dbIntoSpeaker} dB
            </motion.div>
            <div className="text-[9px] font-mono text-muted-foreground mt-0.5">
              dB INTO SPEAKER
            </div>
          </div>
          <div className="bg-navy-deep rounded p-3 border border-electric-blue/10 text-center">
            <motion.div
              className="text-2xl font-mono font-black neon-amber"
              animate={isPlaying ? { opacity: [1, 0.8, 1] } : {}}
              transition={{ duration: 0.5, repeat: Number.POSITIVE_INFINITY }}
            >
              {systemWatts}W
            </motion.div>
            <div className="text-[9px] font-mono text-muted-foreground mt-0.5">
              SYSTEM POWER OUT
            </div>
          </div>
        </div>

        <div className="space-y-1 text-[9px] font-mono">
          <div className="flex justify-between bg-navy-deep rounded px-3 py-1.5 border border-electric-blue/10">
            <span className="text-muted-foreground">
              WHAT MY SYSTEM IS PUTTING OUT
            </span>
            <span className="neon-blue font-bold">{dbIntoSpeaker} dB</span>
          </div>
          <div className="flex justify-between bg-navy-deep rounded px-3 py-1.5 border border-electric-blue/10">
            <span className="text-muted-foreground">
              HOW LOUD MY SYSTEM GETS
            </span>
            <span className="neon-amber font-bold">{systemWatts}W</span>
          </div>
          <div className="flex justify-between bg-navy-deep rounded px-3 py-1.5 border border-electric-blue/10">
            <span className="text-muted-foreground">
              MUSIC MOVING ON SCREEN
            </span>
            <span
              className={`font-bold ${isPlaying ? "text-green-signal" : "text-muted-foreground"}`}
            >
              {isPlaying ? "✓ LIVE" : "IDLE"}
            </span>
          </div>
        </div>
      </div>
    </Panel>
  );
}

// ─── 12. APP CORRECTION CENTER ────────────────────────────────────────────────
function AppCorrectionCenter() {
  const readings = [
    { label: "HEALING", val: "9.0", color: "oklch(0.72 0.18 145)" },
    { label: "RESTORING", val: "9.0", color: "oklch(0.72 0.18 145)" },
    { label: "FREEZING", val: "9.0", color: "oklch(0.65 0.22 220)" },
    { label: "MONITORING", val: "9.0", color: "oklch(0.65 0.22 220)" },
    { label: "SCANNING", val: "9.0", color: "oklch(0.72 0.18 55)" },
  ];

  const [toolCount, setToolCount] = useState(699800);
  useEffect(() => {
    const id = setInterval(() => {
      setToolCount((p) =>
        p >= 700000 ? 700000 : p + Math.floor(Math.random() * 50 + 20),
      );
    }, 80);
    return () => clearInterval(id);
  }, []);

  return (
    <Panel variant="green">
      <PanelHeader
        icon={<Activity className="w-4 h-4" />}
        title="APP CORRECTION CENTER"
        variant="green"
      />
      <div className="p-4 space-y-4">
        {/* Boxed title */}
        <div
          className="text-center py-2 rounded-md font-display font-black text-sm tracking-widest"
          style={{
            background: "oklch(0.72 0.18 145 / 0.1)",
            border: "2px solid oklch(0.72 0.18 145 / 0.4)",
            color: "oklch(0.80 0.18 145)",
          }}
        >
          THIS IS THE APP CORRECTION CENTER
        </div>

        {/* 5 readings */}
        <div className="grid grid-cols-5 gap-2">
          {readings.map(({ label, val, color }, i) => (
            <motion.div
              key={label}
              className="text-center bg-navy-deep rounded p-2 border"
              style={{ borderColor: `${color}30` }}
              animate={{ opacity: [1, 0.7, 1] }}
              transition={{
                duration: 1.2,
                repeat: Number.POSITIVE_INFINITY,
                delay: i * 0.25,
              }}
            >
              <div
                className="text-2xl font-mono font-black"
                style={{ color, textShadow: `0 0 12px ${color}80` }}
              >
                {val}
              </div>
              <div className="text-[8px] font-mono text-muted-foreground mt-0.5 leading-tight">
                {label}
              </div>
            </motion.div>
          ))}
        </div>

        {/* Tool count */}
        <div className="text-center bg-navy-deep rounded p-3 border border-green-signal/15">
          <motion.div
            className="text-xl font-mono font-black neon-green"
            animate={{ opacity: [1, 0.7, 1] }}
            transition={{ duration: 0.5, repeat: Number.POSITIVE_INFINITY }}
          >
            {toolCount.toLocaleString()}
          </motion.div>
          <div className="text-[9px] font-mono text-muted-foreground tracking-widest">
            SOFTWARE TOOLS — APP FIXES ITSELF AUTOMATICALLY
          </div>
        </div>

        {/* Never status row */}
        <div className="grid grid-cols-4 gap-1.5">
          {[
            "NEVER COLLAPSES",
            "NEVER LAGS",
            "NEVER SHUTS",
            "NEVER FREEZES",
          ].map((text) => (
            <div
              key={text}
              className="text-center bg-navy-deep rounded py-1.5 border border-green-signal/20"
            >
              <div className="text-[8px] font-mono font-bold text-green-signal leading-tight">
                {text}
              </div>
            </div>
          ))}
        </div>

        {/* Class badge */}
        <div className="text-center text-[10px] font-mono font-bold tracking-widest">
          <span
            style={{
              color: "oklch(0.80 0.18 55)",
              textShadow: "0 0 10px oklch(0.72 0.18 55 / 0.5)",
            }}
          >
            at/Bt/ct/d — HIGH TOP ADVANCE APP CLASSES — ABOVE STANDARD — MORE
            SUPER
          </span>
        </div>
      </div>
    </Panel>
  );
}

// ─── System Health Monitor Bar ────────────────────────────────────────────────
function SystemMonitor({ superPower }: { superPower: boolean }) {
  const [scanVal, setScanVal] = useState(0);
  useEffect(() => {
    const id = setInterval(() => {
      setScanVal((p) =>
        p >= 700000 ? 0 : p + Math.floor(Math.random() * 800 + 300),
      );
    }, 50);
    return () => clearInterval(id);
  }, []);

  return (
    <div
      className="flex items-center gap-4 px-4 py-2 text-[10px] font-mono flex-wrap"
      style={{
        background: "oklch(0.08 0.022 255)",
        borderBottom: "1px solid oklch(0.65 0.22 220 / 0.15)",
      }}
    >
      <span className="font-bold text-electric-blue-bright tracking-widest shrink-0">
        9.0 SYS
      </span>
      <span className="text-green-signal">HEALTH: 100%</span>
      <span className="text-muted-foreground">|</span>
      <span className="text-electric-blue-bright">
        SCAN: {scanVal.toLocaleString()}/700,000
      </span>
      <span className="text-muted-foreground">|</span>
      <span className="text-green-signal">AUTO-HEALING ACTIVE</span>
      <span className="text-muted-foreground">|</span>
      <motion.span
        className="text-amber-hot"
        animate={{ opacity: [1, 0.3, 1] }}
        transition={{ duration: 1.5, repeat: Number.POSITIVE_INFINITY }}
      >
        ZERO ERRORS DETECTED
      </motion.span>
      {superPower && (
        <>
          <span className="text-muted-foreground">|</span>
          <motion.span
            className="neon-amber font-bold"
            animate={{ opacity: [1, 0.4, 1] }}
            transition={{ duration: 0.6, repeat: Number.POSITIVE_INFINITY }}
          >
            ⚡ SUPER POWER ACTIVE
          </motion.span>
        </>
      )}
      <div className="ml-auto flex items-center gap-2 shrink-0">
        <div className="w-20 h-1.5 bg-navy-deep rounded overflow-hidden border border-green-signal/20">
          <motion.div
            className="h-full rounded"
            style={{
              background: "oklch(0.72 0.18 145)",
              boxShadow: "0 0 5px oklch(0.72 0.18 145 / 0.6)",
            }}
            animate={{ width: ["94%", "100%", "97%"] }}
            transition={{ duration: 3, repeat: Number.POSITIVE_INFINITY }}
          />
        </div>
        <span className="text-green-signal font-bold">100%</span>
      </div>
    </div>
  );
}

// ─── Power Output Readout ─────────────────────────────────────────────────────
function PowerOutputPanel({
  volume,
  booster,
  superPower,
}: {
  volume: number;
  booster: number;
  superPower: boolean;
}) {
  const [flicker, setFlicker] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setFlicker(Math.random() * 80), 250);
    return () => clearInterval(id);
  }, []);

  const watts = Math.round((booster / 1000) * (volume / 100) * 1000 + flicker);
  const db = watts > 0 ? Math.round(10 * Math.log10(watts + 1) + 58) : 0;

  return (
    <Panel>
      <PanelHeader
        icon={<Activity className="w-4 h-4" />}
        title="POWER OUTPUT READOUT"
      />
      <div className="p-4 grid grid-cols-2 gap-3">
        <div className="text-center bg-navy-deep rounded p-3 border border-electric-blue/10">
          <motion.div
            className="text-3xl font-mono font-black neon-blue tabular-nums"
            animate={{ opacity: [1, 0.85, 1] }}
            transition={{ duration: 0.3, repeat: Number.POSITIVE_INFINITY }}
          >
            {watts.toLocaleString()}
          </motion.div>
          <div className="text-[9px] font-mono text-muted-foreground mt-1 tracking-widest">
            WATTS OUT
          </div>
        </div>
        <div className="text-center bg-navy-deep rounded p-3 border border-amber-hot/10">
          <motion.div
            className="text-3xl font-mono font-black neon-amber tabular-nums"
            animate={{ opacity: [1, 0.85, 1] }}
            transition={{
              duration: 0.25,
              repeat: Number.POSITIVE_INFINITY,
              delay: 0.12,
            }}
          >
            {db}
          </motion.div>
          <div className="text-[9px] font-mono text-muted-foreground mt-1 tracking-widest">
            dB LEVEL
          </div>
        </div>
        {superPower && (
          <motion.div
            className="col-span-2 text-center text-[10px] font-mono font-black tracking-widest neon-amber"
            animate={{ opacity: [1, 0.3, 1] }}
            transition={{ duration: 0.6, repeat: Number.POSITIVE_INFINITY }}
          >
            ⚡ SUPER POWER ENGAGED — 30 THUNDERS ACTIVE ⚡
          </motion.div>
        )}
      </div>
    </Panel>
  );
}

// ─── ROOT APP ─────────────────────────────────────────────────────────────────
export default function App() {
  // ── Battery charging state (0→100 in 20s) ────────────────────────────────
  const [batteryPct, setBatteryPct] = useState(0);
  const [batteryReady, setBatteryReady] = useState(false);
  const batteryStartRef = useRef<number | null>(null);

  useEffect(() => {
    batteryStartRef.current = Date.now();
    const id = setInterval(() => {
      const elapsed = Date.now() - (batteryStartRef.current ?? Date.now());
      const pct = Math.min(100, (elapsed / BATTERY_CHARGE_MS) * 100);
      setBatteryPct(pct);
      if (pct >= 100) {
        setBatteryReady(true);
        clearInterval(id);
      }
    }, 100);
    return () => clearInterval(id);
  }, []);

  // ── Audio ─────────────────────────────────────────────────────────────────
  const audio = useWebAudio();

  // ── App State ─────────────────────────────────────────────────────────────
  const [volume, setVolume] = useState(75);
  const [booster, setBooster] = useState(500);
  const [superPower, setSuperPower] = useState(false);
  const [eqBands, setEqBands] = useState<number[]>(
    Array(EQ_BAND_COUNT).fill(50),
  );

  // ── Backend ───────────────────────────────────────────────────────────────
  const { data: settings } = useGetSettings();
  const setVolumeMut = useSetVolume();
  const setBoosterMut = useSetBooster();
  const setSuperPowerMut = useSetSuperPower();
  const setEqBandsMut = useSetEqBands();

  // Sync from backend when available
  useEffect(() => {
    if (!settings) return;
    setVolume(Number(settings.volume));
    setBooster(Number(settings.boosterLevel));
    setSuperPower(settings.superPowerMode);
    if (settings.eqBands.length === EQ_BAND_COUNT) {
      setEqBands(settings.eqBands.map((b) => Number(b)));
    }
  }, [settings]);

  // ── Sync volume to Web Audio ──────────────────────────────────────────────
  useEffect(() => {
    audio.setVolume(volume);
  }, [volume, audio.setVolume]);

  // ── Sync EQ to Web Audio ──────────────────────────────────────────────────
  useEffect(() => {
    eqBands.forEach((val, i) => {
      // Map 0-100 to -12 to +12 dB, centered at 50 = 0dB
      const gainDb = ((val - 50) / 50) * 12;
      audio.setEqBand(i, gainDb);
    });
  }, [eqBands, audio.setEqBand]);

  // ── Handlers ─────────────────────────────────────────────────────────────
  const handleVolumeChange = useCallback(
    (v: number) => {
      setVolume(v);
      setVolumeMut.mutate(v);
    },
    [setVolumeMut],
  );

  const handleBoosterChange = useCallback(
    (v: number) => {
      setBooster(v);
      setBoosterMut.mutate(v);
    },
    [setBoosterMut],
  );

  const handleSuperPower = useCallback(
    (v: boolean) => {
      setSuperPower(v);
      setSuperPowerMut.mutate(v);
    },
    [setSuperPowerMut],
  );

  const handleEqChange = useCallback(
    (index: number, value: number) => {
      setEqBands((prev) => {
        const next = [...prev];
        next[index] = value;
        setEqBandsMut.mutate(next);
        return next;
      });
    },
    [setEqBandsMut],
  );

  const handleFileSelect = useCallback(
    (file: File) => {
      if (!batteryReady) return;
      audio.loadFile(file);
    },
    [batteryReady, audio.loadFile],
  );

  const handlePlay = useCallback(() => {
    if (!batteryReady) return;
    audio.initAudioCtx();
    audio.play();
  }, [batteryReady, audio.initAudioCtx, audio.play]);

  return (
    <div
      className={`min-h-screen ${superPower ? "super-power-on" : ""}`}
      style={{ background: "oklch(0.07 0.018 255)" }}
    >
      {/* System monitor */}
      <SystemMonitor superPower={superPower} />

      {/* Ticker */}
      <SystemTicker />

      {/* 1. App Header */}
      <AppHeader trackName={audio.fileName ?? ""} />

      {/* Main content */}
      <main className="p-4 md:p-6 max-w-[1800px] mx-auto space-y-4">
        {/* Row 1: Battery + Processor */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* 2. Battery */}
          <BatteryPanel batteryPct={batteryPct} isCharging={!batteryReady} />
          {/* 3. Processor */}
          <ProcessorPanel superPower={superPower} />
        </div>

        {/* 4. Smart Chips */}
        <SmartChipsPanel />

        {/* Row 3: Stabilizer + Super Power */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* 5. Da Bea Stabilizer */}
          <DaBeaStabilizerPanel superPower={superPower} />
          {/* 6. Super Power Mode */}
          <SuperPowerPanel enabled={superPower} onToggle={handleSuperPower} />
        </div>

        {/* Row 4: Music Player + Volume/Booster + Power Output */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* 7. Music Player */}
          <MusicPlayerPanel
            batteryReady={batteryReady}
            fileName={audio.fileName}
            audioLoaded={audio.audioLoaded}
            isPlaying={audio.isPlaying}
            currentTime={audio.currentTime}
            duration={audio.duration}
            onFileSelect={handleFileSelect}
            onPlay={handlePlay}
            onPause={audio.pause}
            onStop={audio.stop}
          />
          {/* 8. Volume & Booster */}
          <VolumeBoosterPanel
            volume={volume}
            booster={booster}
            onVolumeChange={handleVolumeChange}
            onBoosterChange={handleBoosterChange}
          />
          {/* Power Output */}
          <PowerOutputPanel
            volume={volume}
            booster={booster}
            superPower={superPower}
          />
        </div>

        {/* 9. Equalizer */}
        <EqualizerPanel eqBands={eqBands} onEqChange={handleEqChange} />

        {/* 10. Visualizer */}
        <VisualizerPanel
          getAnalyser={audio.getAnalyser}
          isPlaying={audio.isPlaying}
          superPower={superPower}
          trackName={audio.fileName}
        />

        {/* 11. Bluetooth */}
        <BluetoothPanel
          isPlaying={audio.isPlaying}
          volume={volume}
          booster={booster}
        />

        {/* 12. App Correction Center */}
        <AppCorrectionCenter />
      </main>

      {/* Footer */}
      <footer
        className="text-center py-5 text-[10px] font-mono text-muted-foreground/50"
        style={{ borderTop: "1px solid oklch(0.65 0.22 220 / 0.1)" }}
      >
        <div className="mb-1 font-bold tracking-widest text-electric-blue-bright/30">
          GERROD PHILLIN — ENGINEER / PRODUCT DESIGNER — APP BUILT: FEBRUARY 27,
          2027
        </div>
        © {new Date().getFullYear()}.{" "}
        <a
          href={`https://caffeine.ai?utm_source=caffeine-footer&utm_medium=referral&utm_content=${encodeURIComponent(window.location.hostname)}`}
          target="_blank"
          rel="noopener noreferrer"
          className="hover:text-muted-foreground transition-colors"
        >
          Built with ♥ using caffeine.ai
        </a>{" "}
        · GERROD'S SOUND MAGNET v9.0
      </footer>
    </div>
  );
}
