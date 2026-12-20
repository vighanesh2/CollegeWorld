"use client";

import { useState } from "react";
import { CAMPUS_LIST, type CampusId } from "@/lib/game/campus-data";
import { TIER_CONFIG } from "@/lib/game/perf";
import { useGame } from "@/lib/store/game-store";

const btnBase =
  "w-full cursor-pointer rounded-[2px] px-4 py-2.5 text-xs font-semibold uppercase tracking-[0.12em] transition-[background-color,color,transform] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/90 active:scale-[0.985]";
const primary = `${btnBase} bg-[#f5f5f2] text-[#0c0e11] hover:bg-white`;
const secondary = `${btnBase} border border-white/10 bg-white/[0.06] text-white/75 hover:bg-white/[0.12] hover:text-white`;

export function StartScreen({ onStart }: { onStart: () => void }) {
  const campusId = useGame((s) => s.campusId);
  const selectCampus = useGame((s) => s.selectCampus);
  const ready = useGame((s) => s.ready);
  const progress = useGame((s) => s.loadProgress);
  const error = useGame((s) => s.loadError);
  const pct = Math.max(4, Math.min(99, Math.round(progress * 100)));

  return (
    <div
      className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-end pb-[max(12vh,env(safe-area-inset-bottom))] select-none"
      style={{
        background:
          "radial-gradient(ellipse 85% 75% at 50% 42%, rgba(0,0,0,0) 42%, rgba(8,10,13,0.52) 100%), linear-gradient(to top, rgba(8,10,13,0.68) 0%, rgba(8,10,13,0) 32%)",
      }}
    >
      <div className="pointer-events-auto flex flex-col items-center gap-4">
        <div
          role="group"
          aria-label="Select campus"
          className="grid w-[340px] max-w-[90vw] grid-cols-2 rounded-[2px] border border-white/15 bg-[#0c0e11]/78 p-1 shadow-[0_8px_24px_rgba(0,0,0,0.4)] backdrop-blur-md"
        >
          {CAMPUS_LIST.map((c) => {
            const active = campusId === c.id;
            return (
              <button
                key={c.id}
                type="button"
                aria-pressed={active}
                onClick={() => selectCampus(c.id)}
                className={`flex cursor-pointer flex-col items-center rounded-[2px] px-3 py-2 text-center transition-[background-color,color] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/90 ${
                  active
                    ? "bg-[#f5f5f2] text-[#0c0e11]"
                    : "bg-transparent text-white/75 hover:bg-white/[0.08] hover:text-white"
                }`}
              >
                <span className="whitespace-nowrap font-display text-sm font-bold uppercase leading-tight tracking-[0.14em]">
                  {c.label}
                </span>
                <span
                  className={`mt-0.5 whitespace-nowrap text-[10px] font-medium tracking-[0.06em] ${
                    active ? "text-[#0c0e11]/65" : "text-white/45"
                  }`}
                >
                  {c.subtitle}
                </span>
              </button>
            );
          })}
        </div>

        {error ? (
          <div
            role="alert"
            className="rounded-[2px] border border-white/15 bg-black/85 px-5 py-2.5 text-xs font-medium text-[#f5f5f2] shadow-xl"
          >
            {error}
          </div>
        ) : ready ? (
          <button
            type="button"
            onClick={onStart}
            autoFocus
            className="cursor-pointer rounded-[2px] bg-[#f5f5f2] px-11 py-3.5 font-display text-lg font-bold uppercase tracking-[0.2em] text-[#0c0e11] shadow-[0_10px_30px_rgba(0,0,0,0.45)] transition-[background-color,transform,box-shadow] duration-150 hover:-translate-y-[1px] hover:bg-white hover:shadow-[0_14px_36px_rgba(0,0,0,0.55)] active:translate-y-0 active:scale-[0.985] sm:text-xl"
          >
            Start Exploring
          </button>
        ) : (
          <div role="status" aria-label="Loading" className="flex w-64 flex-col items-center gap-2">
            <div className="h-[2px] w-full overflow-hidden bg-white/20">
              <div
                className="h-full bg-white transition-[width] duration-200 ease-out"
                style={{ width: `${pct}%` }}
              />
            </div>
            <span className="font-mono text-[11px] font-medium tabular-nums tracking-[0.16em] text-white/75">
              {pct}%
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

export function PauseMenu({
  onResume,
  onSelectCampus,
}: {
  onResume: () => void;
  onSelectCampus?: (id: CampusId) => void;
}) {
  const campusId = useGame((s) => s.campusId);
  const selectCampus = useGame((s) => s.selectCampus);
  const sensitivity = useGame((s) => s.sensitivity);
  const setSensitivity = useGame((s) => s.setSensitivity);
  const muted = useGame((s) => s.muted);
  const volume = useGame((s) => s.volume);
  const setMuted = useGame((s) => s.setMuted);
  const setVolume = useGame((s) => s.setVolume);
  const toggleMuted = useGame((s) => s.toggleMuted);
  const quality = useGame((s) => s.quality);
  const setQuality = useGame((s) => s.setQuality);
  const activeTier = useGame((s) => s.activeTier);
  const timeMode = useGame((s) => s.timeMode);
  const setTimeMode = useGame((s) => s.setTimeMode);
  const [credits, setCredits] = useState(false);

  return (
    <div
      className="absolute inset-0 z-20 flex items-center justify-center overflow-y-auto bg-black/60 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-[max(1rem,env(safe-area-inset-top))] backdrop-blur-[3px]"
      role="dialog"
      aria-modal="true"
      aria-label="Paused"
    >
      <div className="animate-snap my-auto max-h-[min(92dvh,720px)] w-full max-w-sm overflow-y-auto rounded-[2px] border border-white/12 bg-[#0d0f12]/94 p-6 text-[#f5f5f2] shadow-2xl">
        {credits ? (
          <>
            <h2 className="font-display text-2xl font-bold uppercase tracking-[0.14em] text-[#f5f5f2]">
              Credits
            </h2>
            <div className="mt-4 max-h-64 space-y-3 overflow-y-auto pr-1 text-xs leading-relaxed text-white/65">
              <p>
                Character: &ldquo;Aesthetic boy.&rdquo; by leusPlay. Trees: &ldquo;Gravel Rally tree pack&rdquo; by deni_spa.
                Bicycle: &ldquo;002_ Gym Equipments_ Bicycle With Basket&rdquo; by Average3DmodelEnjoyer.
                Benches by Jamie McFarlane &amp; Mehdi Shahsavan; &ldquo;Cartoon Sports Car&rdquo; by RCC Design;
                &ldquo;Ford Crown Victoria New York Taxi Yellow Cab&rdquo; by Nieve5677;
                &ldquo;Grass&rdquo; by MauroGonzalezA (CC-BY-4.0). &ldquo;Ford Ranger 2019&rdquo; by TSB3DMODELS (CC-BY-NC-4.0).
                Generic Car by assetfactory; SLK 55 AMG, Crafter &amp; Jetta GLI by geyges (Sketchfab Standard).
              </p>
              <p>
                Map data © OpenStreetMap contributors (ODbL). Elevation: USGS 3DEP (public domain).
              </p>
            </div>
            <button type="button" className={`${secondary} mt-5`} onClick={() => setCredits(false)}>
              Back
            </button>
          </>
        ) : (
          <>
            <h2 className="font-display text-2xl font-bold uppercase tracking-[0.14em] text-[#f5f5f2]">
              Paused
            </h2>

            <label className="mt-6 block">
              <span className="flex items-center justify-between">
                <span className="text-[11px] font-medium uppercase tracking-[0.12em] text-white/60">
                  Sensitivity
                </span>
                <span className="font-mono text-xs tabular-nums text-[#f5f5f2]">
                  {sensitivity.toFixed(1)}
                </span>
              </span>
              <input
                type="range"
                min={0.3}
                max={2.5}
                step={0.1}
                value={sensitivity}
                onChange={(e) => setSensitivity(Number(e.target.value))}
                className="mt-2.5 w-full cursor-pointer accent-white"
              />
            </label>

            <div className="mt-5">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="pause-sound-volume"
                  className="text-[11px] font-medium uppercase tracking-[0.12em] text-white/60"
                >
                  Sound
                </label>
                <span className="font-mono text-xs tabular-nums text-[#f5f5f2]">
                  {muted ? "Muted" : `${Math.round(volume * 100)}%`}
                </span>
              </div>
              <div className="mt-2.5 flex items-center gap-3">
                <button
                  type="button"
                  aria-pressed={muted}
                  aria-label={muted ? "Unmute sound" : "Mute sound"}
                  onClick={toggleMuted}
                  className="w-16 shrink-0 cursor-pointer rounded-[2px] border border-white/10 bg-white/[0.06] px-2 py-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-white/75 transition-[background-color,color] duration-150 hover:bg-white/[0.12] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/90"
                >
                  {muted ? "Unmute" : "Mute"}
                </button>
                <input
                  id="pause-sound-volume"
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={muted ? 0 : volume}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    setVolume(next);
                    if (muted && next > 0) setMuted(false);
                  }}
                  className="w-full cursor-pointer accent-white"
                />
              </div>
            </div>

            <fieldset className="mt-5">
              <legend className="w-full">
                <span className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium uppercase tracking-[0.12em] text-white/60">
                    Graphics
                  </span>
                  {quality === "auto" && (
                    <span className="text-[11px] text-white/45">
                      Currently {TIER_CONFIG[activeTier].label}
                    </span>
                  )}
                </span>
              </legend>
              <div className="mt-2 grid grid-cols-4 gap-1.5">
                {(
                  [
                    ["auto", "Auto"],
                    ["high", "High"],
                    ["medium", "Medium"],
                    ["low", "Low"],
                  ] as const
                ).map(([q, label]) => (
                  <button
                    key={q}
                    type="button"
                    aria-pressed={quality === q}
                    onClick={() => setQuality(q)}
                    className={`${quality === q ? primary : secondary} px-2 py-2`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </fieldset>

            <fieldset className="mt-4">
              <legend className="text-[11px] font-medium uppercase tracking-[0.12em] text-white/60">
                Time of day
              </legend>
              <div className="mt-2 grid grid-cols-3 gap-1.5">
                {(
                  [
                    ["auto", "Local"],
                    ["day", "Day"],
                    ["night", "Night"],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={timeMode === mode}
                    onClick={() => setTimeMode(mode)}
                    className={`${timeMode === mode ? primary : secondary} px-2 py-2`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </fieldset>

            <fieldset className="mt-4">
              <legend className="text-[11px] font-medium uppercase tracking-[0.12em] text-white/60">
                Campus
              </legend>
              <div className="mt-2 grid grid-cols-2 gap-1.5">
                {CAMPUS_LIST.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={campusId === c.id}
                    onClick={() => {
                      if (c.id === campusId) return;
                      if (onSelectCampus) onSelectCampus(c.id);
                      else {
                        if (document.pointerLockElement) document.exitPointerLock();
                        selectCampus(c.id);
                      }
                    }}
                    className={`${campusId === c.id ? primary : secondary} px-2 py-2`}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
            </fieldset>

            <div className="mt-6 space-y-2 border-t border-white/10 pt-5">
              <button type="button" className={primary} onClick={onResume} autoFocus>
                Resume
              </button>
              <button type="button" className={secondary} onClick={() => setCredits(true)}>
                Credits
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
