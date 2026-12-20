"use client";

import { useEffect, useState } from "react";
import { getCampus } from "@/lib/game/campus-data";
import { effectiveHour, formatClock, type TimeMode } from "@/lib/game/time-of-day";
import { live, useGame } from "@/lib/store/game-store";
import { BigMap } from "./BigMap";
import { Minimap } from "./Minimap";
import { useTouchPlay } from "./TouchControls";

const chip =
  "rounded-[2px] border border-white/12 bg-[#0c0e11]/78 text-[#f5f5f2] backdrop-blur-md";
const chipInteractive =
  `${chip} cursor-pointer transition-colors hover:border-white/22 hover:bg-[#171a20]/88`;
const keycap =
  "ml-1.5 inline-block rounded-[2px] border border-white/15 bg-white/10 px-1.5 py-[3px] font-display text-[11px] font-bold uppercase leading-none tracking-[0.06em] text-white/85";

const FOOT_CONTROLS: [string, string][] = [
  ["WASD", "Move"],
  ["Shift", "Run"],
  ["Space", "Jump"],
  ["F", "Vehicle"],
  ["T", "Time"],
  ["M", "Map"],
];

export function HUD() {
  const campusId = useGame((s) => s.campusId);
  const ready = useGame((s) => s.ready);
  const near = useGame((s) => s.nearLandmark);
  const discovered = useGame((s) => s.discovered);
  const mapOpen = useGame((s) => s.mapOpen);
  const toggleMap = useGame((s) => s.toggleMap);
  const setPaused = useGame((s) => s.setPaused);
  const prompt = useGame((s) => s.prompt);
  const driving = useGame((s) => s.driving);
  const perfNotice = useGame((s) => s.perfNotice);
  const touch = useTouchPlay();
  const inCar = !!driving && driving !== "bike";

  const campus = ready ? getCampus(campusId) : null;
  if (!campus) return null;
  const LANDMARKS = campus.landmarks;
  const nearL = LANDMARKS.find((l) => l.id === near);

  return (
    <div className="pointer-events-none absolute inset-0 z-[15] select-none">
      {/* top-right status strip */}
      <div
        className="pointer-events-auto absolute flex items-center gap-1.5"
        style={{
          right: "max(12px, env(safe-area-inset-right))",
          top: "max(12px, env(safe-area-inset-top))",
        }}
      >
        <TimeToggle compact={touch} />
        <div className={`${chip} px-2.5 py-1.5 text-xs tabular-nums ${touch ? "px-2" : "px-3"}`}>
          <span className="font-semibold text-[#f5f5f2]">{discovered.length}</span>
          <span className="text-white/45"> / {LANDMARKS.length}</span>
        </div>
        <button
          type="button"
          onClick={toggleMap}
          className={`${chipInteractive} px-2.5 py-1.5 text-xs font-medium`}
        >
          Map {!touch && <kbd className={keycap}>M</kbd>}
        </button>
        <button
          type="button"
          onClick={() => setPaused(true)}
          className={`${chipInteractive} px-2.5 py-1.5 text-xs font-medium`}
        >
          Menu {!touch && <kbd className={keycap}>Esc</kbd>}
        </button>
      </div>

      {/* radar */}
      {!mapOpen && (
        <div
          className="absolute"
          style={
            touch
              ? { left: "max(10px, env(safe-area-inset-left))", top: "max(56px, calc(env(safe-area-inset-top) + 48px))" }
              : { left: 20, bottom: 20 }
          }
        >
          <Minimap size={touch ? 108 : 210} />
        </div>
      )}
      {driving && !mapOpen && <Speedometer kmh touch={touch} />}

      {/* vehicle prompt */}
      {prompt && !mapOpen && (
        <div className={`absolute left-1/2 -translate-x-1/2 ${touch ? "bottom-[9.5rem]" : "bottom-24"}`}>
          <div className={`${chip} flex items-center gap-2.5 px-3.5 py-2 text-xs font-medium tracking-wide`}>
            <kbd className="rounded-[2px] bg-[#f5f5f2] px-2 py-[3px] font-display text-xs font-bold uppercase leading-none tracking-[0.06em] text-[#0c0e11]">
              {touch ? "Use" : "F"}
            </kbd>
            <span>{prompt}</span>
          </div>
        </div>
      )}

      {mapOpen && <BigMap onClose={toggleMap} />}

      {/* building / zone name banner */}
      {nearL && !mapOpen && (
        <div
          key={nearL.id}
          className={`absolute left-1/2 -translate-x-1/2 text-center ${touch ? "max-w-[92vw]" : "top-20"}`}
          style={touch ? { top: "max(176px, calc(env(safe-area-inset-top) + 168px))" } : undefined}
        >
          <p
            className={`animate-zone px-4 font-display font-bold uppercase tracking-[0.18em] text-[#f5f5f2] ${touch ? "text-base leading-tight" : "whitespace-nowrap text-2xl sm:text-3xl"}`}
            style={{ textShadow: "0 2px 12px rgba(0,0,0,0.8), 0 1px 2px rgba(0,0,0,0.9)" }}
          >
            {nearL.name}
          </p>
        </div>
      )}

      {/* adaptive graphics notice */}
      {perfNotice && !mapOpen && (
        <div
          role="status"
          aria-live="polite"
          className={`animate-snap absolute left-1/2 -translate-x-1/2 whitespace-nowrap rounded-[2px] border border-white/12 bg-[#0c0e11]/82 px-3 py-1 text-xs text-white/80 backdrop-blur-md ${touch ? "bottom-[9.5rem]" : "bottom-12"}`}
        >
          {perfNotice}
        </div>
      )}

      {/* compact controls strip */}
      {!touch && (
        <div
          className={`absolute bottom-4 right-4 flex items-center gap-4 whitespace-nowrap rounded-[2px] border border-white/12 bg-[#0c0e11]/72 px-3.5 py-2 text-[11px] font-medium text-white/75 backdrop-blur-md ${mapOpen ? "hidden" : ""}`}
        >
          {(driving
            ? ([
                ["W/S", inCar ? "Drive" : "Pedal"],
                ["A/D", "Steer"],
                ["Shift", "Boost"],
                ["Space", "Brake"],
                ["F", "Exit"],
              ] as [string, string][])
            : FOOT_CONTROLS
          ).map(([key, action]) => (
            <span key={key} className="flex items-center gap-1.5">
              <kbd className="rounded-[2px] border border-white/18 bg-white/10 px-1.5 py-[3px] font-display text-[11px] font-bold uppercase leading-none tracking-[0.06em] text-[#f5f5f2]">
                {key}
              </kbd>
              <span>{action}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** Clock + day/night mode switcher cycling Auto (user local time) -> Day -> Night. */
function TimeToggle({ compact }: { compact: boolean }) {
  const timeMode = useGame((s) => s.timeMode);
  const cycleTimeMode = useGame((s) => s.cycleTimeMode);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    if (timeMode !== "auto") return;
    const id = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(id);
  }, [timeMode]);

  const hour = effectiveHour(timeMode, now);
  const clockText = formatClock(hour);
  const isNight = timeMode === "night" || (timeMode === "auto" && (hour < 6 || hour >= 19.5));
  const label: Record<TimeMode, string> = {
    auto: clockText,
    day: "Day",
    night: "Night",
  };
  const title =
    timeMode === "auto"
      ? `Local time (${clockText}) — click or press T to switch to Day`
      : timeMode === "day"
        ? "Daytime — click or press T to switch to Night"
        : "Nighttime — click or press T to return to local time";

  return (
    <button
      type="button"
      onClick={cycleTimeMode}
      title={title}
      aria-label={title}
      className={`${chipInteractive} flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium`}
    >
      {isNight ? (
        <svg className="h-3.5 w-3.5 text-white/75" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79Z" />
        </svg>
      ) : (
        <svg className="h-3.5 w-3.5 text-white/80" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <circle cx="12" cy="12" r="4" fill="currentColor" />
          <path strokeLinecap="round" d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41" />
        </svg>
      )}
      <span className={timeMode === "auto" ? "tabular-nums" : ""}>{label[timeMode]}</span>
      {!compact && <kbd className={keycap}>T</kbd>}
    </button>
  );
}

/** Speed readout while riding or driving (polls the per-frame live state). */
function Speedometer({ kmh, touch }: { kmh: boolean; touch: boolean }) {
  const [v, setV] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setV(live.speed), 100);
    return () => clearInterval(id);
  }, []);
  const value = Math.round(kmh ? v * 3.6 : v * 2.237);
  return (
    <div
      className={`${chip} absolute flex items-baseline gap-1.5 px-3 py-1.5 ${touch ? "bottom-[9.4rem] left-3" : "bottom-6 left-[240px] px-4 py-2"}`}
    >
      <span className={`font-display font-bold leading-none tabular-nums text-[#f5f5f2] ${touch ? "text-2xl" : "text-3xl"}`}>
        {value}
      </span>
      <span className="font-display text-xs font-semibold uppercase tracking-[0.12em] text-white/55">
        {kmh ? "km/h" : "mph"}
      </span>
    </div>
  );
}
