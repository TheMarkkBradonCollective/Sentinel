"use client";

import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { HealthBadge, healthLabel } from "@/components/platforms-ui";
import { clampIndex, coverTheme, coverTransform, plannedPercent } from "@/lib/platforms/shelf";
import type { ProjectIntelligence } from "@/lib/platforms/types";

type SoftwareShelfProps = {
  projects: ProjectIntelligence[];
  index: number;
  onSelect: (index: number) => void;
  onOpen: (project: ProjectIntelligence) => void;
};

function monogram(name: string): string {
  const words = name.replace(/[^A-Za-z0-9 ]/g, " ").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "S";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

export default function SoftwareShelf({ projects, index, onSelect, onOpen }: SoftwareShelfProps) {
  const selected = clampIndex(index, projects.length);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const gesture = useRef({ startX: 0, startIndex: 0, lastX: 0, lastAt: 0, velocity: 0 });
  const suppressClick = useRef(false);
  const openTimer = useRef<number | null>(null);
  const wheelAccumulator = useRef(0);
  const lastWheelNav = useRef(0);

  const [drag, setDrag] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  useEffect(() => () => {
    if (openTimer.current != null) window.clearTimeout(openTimer.current);
  }, []);

  useEffect(() => {
    if (!dragging) return;
    const move = (event: PointerEvent) => {
      const state = gesture.current;
      const delta = event.clientX - state.startX;
      const now = performance.now();
      const elapsed = now - state.lastAt;
      if (elapsed > 8) {
        state.velocity = (event.clientX - state.lastX) / elapsed;
        state.lastX = event.clientX;
        state.lastAt = now;
      }
      const limit = Math.max(140, (viewportRef.current?.clientWidth ?? 640) * 0.55);
      setDrag(Math.max(-limit, Math.min(limit, delta)));
    };
    const end = (event: PointerEvent) => {
      const state = gesture.current;
      const delta = event.clientX - state.startX;
      const threshold = 46;
      setDragging(false);
      setDrag(0);
      if (Math.abs(delta) <= threshold) return;
      const direction = delta < 0 ? 1 : -1;
      const extra = Math.min(2, Math.floor((Math.abs(delta) - threshold) / 280));
      const momentum = Math.abs(state.velocity) > 0.45 ? (state.velocity < 0 ? 1 : -1) : 0;
      let steps = 1 + extra;
      if (momentum === direction) steps += 1;
      suppressClick.current = true;
      onSelect(clampIndex(state.startIndex + direction * steps, projects.length));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  }, [dragging, projects.length, onSelect]);

  useEffect(() => {
    const element = viewportRef.current;
    if (!element) return;
    const handleWheel = (event: WheelEvent) => {
      const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY) || event.shiftKey;
      if (!horizontal) return;
      const delta = event.deltaX || (event.shiftKey ? event.deltaY : 0);
      if (!delta) return;
      event.preventDefault();
      wheelAccumulator.current += delta;
      const now = performance.now();
      if (Math.abs(wheelAccumulator.current) >= 40 && now - lastWheelNav.current > 150) {
        const direction = wheelAccumulator.current > 0 ? 1 : -1;
        wheelAccumulator.current = 0;
        lastWheelNav.current = now;
        onSelect(clampIndex(selected + direction, projects.length));
      }
    };
    element.addEventListener("wheel", handleWheel, { passive: false });
    return () => element.removeEventListener("wheel", handleWheel);
  }, [selected, projects.length, onSelect]);

  function beginGesture(event: React.PointerEvent<HTMLDivElement>) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if (opening) return;
    gesture.current = {
      startX: event.clientX,
      startIndex: selected,
      lastX: event.clientX,
      lastAt: performance.now(),
      velocity: 0,
    };
    suppressClick.current = false;
    setDragging(true);
  }

  function openProject(project: ProjectIntelligence) {
    if (reducedMotion) {
      onOpen(project);
      return;
    }
    setOpening(project.fullName);
    openTimer.current = window.setTimeout(() => onOpen(project), 190);
  }

  function activate(target: number, project: ProjectIntelligence) {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    if (target !== selected) {
      onSelect(target);
      return;
    }
    openProject(project);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
      event.preventDefault();
      onSelect(clampIndex(selected + (event.key === "ArrowRight" ? 1 : -1), projects.length));
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      onSelect(event.key === "Home" ? 0 : Math.max(0, projects.length - 1));
      return;
    }
    if (event.key === "Enter" && event.target === viewportRef.current && projects[selected]) {
      event.preventDefault();
      openProject(projects[selected]);
    }
  }

  const active = projects[selected];

  return (
    <div className="shelf">
      <div
        className={`shelf-stage${dragging ? " dragging" : ""}`}
        ref={viewportRef}
        role="region"
        aria-roledescription="carousel"
        aria-label="MyPlatforms software shelf"
        tabIndex={0}
        onKeyDown={handleKeyDown}
        onPointerDown={beginGesture}
        style={{ "--drag": `${drag}px` } as CSSProperties}
      >
        <span className="shelf-glow" aria-hidden="true" />
        <div className="shelf-track">
          {projects.map((project, position) => {
            const delta = position - selected;
            const transform = coverTransform(delta);
            const theme = coverTheme(project.fullName);
            const percent = plannedPercent(project);
            const style = {
              "--delta": transform.offset,
              "--rotate": `${transform.rotate}deg`,
              "--scale": transform.scale,
              "--depth": `${transform.depth}px`,
              "--opacity": transform.visible ? transform.opacity : 0,
              "--hue": theme.hue,
              "--hue2": theme.hue2,
              zIndex: 12 - Math.abs(transform.offset),
            } as CSSProperties;
            return (
              <article
                key={project.fullName}
                className={`shelf-item${delta === 0 ? " selected" : ""}${opening === project.fullName ? " opening" : ""}`}
                style={style}
                aria-hidden={!transform.visible}
              >
                <div className="shelf-box">
                  <span className="shelf-edge shelf-edge-left" aria-hidden="true">
                    <i />
                    <em>{project.name}</em>
                  </span>
                  <span className="shelf-edge shelf-edge-right" aria-hidden="true" />
                  <button
                    type="button"
                    className="shelf-front"
                    tabIndex={delta === 0 ? 0 : -1}
                    aria-label={`${project.name}, ${healthLabel(project.health)}, ${percent}% of planned work checked. ${delta === 0 ? "Open dashboard" : "Bring to centre"}.`}
                    aria-current={delta === 0 ? "true" : undefined}
                    onClick={() => activate(position, project)}
                  >
                    <span className={`shelf-art art-${theme.pattern}`} aria-hidden="true">
                      <span className="shelf-mono">{monogram(project.name)}</span>
                      {project.artwork && (
                        <img
                          className={project.artwork.kind === "cover" ? "shelf-cover" : "shelf-logo"}
                          src={project.artwork.url}
                          alt=""
                          loading="lazy"
                          decoding="async"
                          draggable={false}
                          onError={(event) => { event.currentTarget.style.display = "none"; }}
                        />
                      )}
                      <span className="shelf-art-lines" />
                      <span className="shelf-art-grain" />
                    </span>
                    <span className="shelf-scrim" aria-hidden="true" />
                    <span className="shelf-brandline">
                      <span className="shelf-mark">S</span>
                      <span>SENTINEL</span>
                      <em>{project.language ?? (project.private ? "PRIVATE" : "PUBLIC")}</em>
                    </span>
                    <span className="shelf-title">
                      <b>{project.name}</b>
                      <small>{project.description || project.owner}</small>
                    </span>
                    <span className="shelf-foot">
                      <span className={`shelf-health ${project.health}`}><i />{healthLabel(project.health)}</span>
                      <span className="shelf-percent">{project.planSummary.tasksTotal ? `${percent}%` : "—"}</span>
                    </span>
                    <span className="shelf-sheen" aria-hidden="true" />
                  </button>
                </div>
                <span className="shelf-item-shadow" aria-hidden="true" />
              </article>
            );
          })}
        </div>
        <div className="shelf-plank" aria-hidden="true"><i /></div>
      </div>

      <div className="shelf-controls">
        <button type="button" className="shelf-step" onClick={() => onSelect(clampIndex(selected - 1, projects.length))} disabled={selected === 0} aria-label="Previous project">
          <ChevronLeft size={17} />
        </button>
        <p className="shelf-position" aria-live="polite">
          <b>{selected + 1}</b> / {projects.length}
          <span>{active ? active.name : "No project"}</span>
        </p>
        <button type="button" className="shelf-step" onClick={() => onSelect(clampIndex(selected + 1, projects.length))} disabled={selected >= projects.length - 1} aria-label="Next project">
          <ChevronRight size={17} />
        </button>
      </div>

      {active && (
        <div className="shelf-hint">
          <HealthBadge health={active.health} />
          <span className="shelf-hint-text">
            Drag, swipe or use ← → to browse. Select the centred box to open {active.name}.
          </span>
        </div>
      )}
    </div>
  );
}
