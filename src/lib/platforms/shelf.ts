import type { ActivityEvent, Finding, ProjectIntelligence } from "./types";

/**
 * Pure helpers for the MyPlatforms software shelf: deterministic cover art,
 * artwork discovery in a repository tree, and the cover-flow geometry.
 */

export const SHELF_PATTERNS = ["orbit", "grid", "strata", "signal", "aperture", "ridge"] as const;
export type ShelfPattern = (typeof SHELF_PATTERNS)[number];
export type ShelfTheme = { hue: number; hue2: number; pattern: ShelfPattern };

export function hashSeed(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** A stable palette + pattern per project, so a box never changes between renders. */
export function coverTheme(seed: string): ShelfTheme {
  const hash = hashSeed(seed);
  const hue = hash % 360;
  return {
    hue,
    hue2: (hue + 42 + ((hash >>> 11) % 48)) % 360,
    pattern: SHELF_PATTERNS[(hash >>> 3) % SHELF_PATTERNS.length],
  };
}

export function clampIndex(index: number, count: number): number {
  if (count <= 0) return 0;
  return Math.min(count - 1, Math.max(0, index));
}

export type CoverTransform = {
  offset: number;
  depth: number;
  rotate: number;
  scale: number;
  opacity: number;
  visible: boolean;
};

/** Neighbouring boxes angle away and recede; the selected box faces the viewer. */
export function coverTransform(delta: number): CoverTransform {
  const offset = Math.max(-4, Math.min(4, delta));
  const distance = Math.abs(offset);
  return {
    offset,
    depth: -distance * 80,
    rotate: offset === 0 ? 0 : offset * -24,
    scale: offset === 0 ? 1 : Math.max(0.74, 1 - distance * 0.085),
    opacity: distance > 3 ? 0 : Math.max(0.2, 1 - distance * 0.2),
    visible: distance <= 3,
  };
}

const IMAGE_EXTENSION = /\.(png|jpe?g|webp|avif|svg)$/i;
const IGNORED_DIRECTORY =
  /(^|\/)(node_modules|\.github|android|ios|vendor|dist|build|coverage|__tests__|tests?|fixtures?|screenshots?|mipmaps?|fastlane)\//i;
const IGNORED_FILE = /(favicon|apple-touch|launcher|play-store|splash|manifest|service-worker|sw)\.(png|jpe?g|webp|avif|svg)$/i;
const COVER_NAME = /(cover|box[-_ ]?art|key[-_ ]?art|banner|hero|social[-_ ]?(card|preview)|artwork)/i;
const LOGO_NAME = /(logo|wordmark|brand)/i;
const MARK_NAME = /(icon|mark|emblem|glyph|symbol)/i;

export type ArtworkCandidate = { path: string; kind: "cover" | "mark" };

function scoreArtwork(path: string): { score: number; kind: "cover" | "mark" } | null {
  if (!IMAGE_EXTENSION.test(path) || path.includes("..")) return null;
  if (IGNORED_DIRECTORY.test(path) || IGNORED_FILE.test(path)) return null;
  const segments = path.split("/");
  if (segments.length > 4) return null;
  const name = segments[segments.length - 1];
  let kind: "cover" | "mark";
  let score: number;
  if (COVER_NAME.test(name)) {
    kind = "cover";
    score = 100;
  } else if (LOGO_NAME.test(name)) {
    kind = "mark";
    score = 80;
  } else if (MARK_NAME.test(name)) {
    kind = "mark";
    score = 60;
  } else {
    return null;
  }
  if (/^(public|assets?|static|docs|img|images)\//i.test(path)) score += 14;
  score -= (segments.length - 1) * 4;
  score += /\.svg$/i.test(name) ? (kind === "cover" ? -8 : 6) : 0;
  return { score, kind };
}

/**
 * Finds the best real artwork file in a repository tree. Covers and key art win
 * over logos, and build output, launcher icons and screenshots are ignored.
 */
export function findArtworkPath(paths: readonly string[]): ArtworkCandidate | null {
  let best: { path: string; kind: "cover" | "mark"; score: number } | null = null;
  for (const path of paths) {
    const scored = scoreArtwork(path);
    if (!scored) continue;
    if (
      !best ||
      scored.score > best.score ||
      (scored.score === best.score && path.localeCompare(best.path) < 0)
    ) {
      best = { path, kind: scored.kind, score: scored.score };
    }
  }
  return best ? { path: best.path, kind: best.kind } : null;
}

export function plannedPercent(project: ProjectIntelligence): number {
  return project.progress.find((bar) => bar.key === "planned")?.percent ?? 0;
}

export type ActivityEntry = { project: ProjectIntelligence; event: ActivityEvent };
export type FindingEntry = { project: ProjectIntelligence; finding: Finding };
export type UpcomingEntry = {
  project: ProjectIntelligence;
  task: ProjectIntelligence["attention"]["upcoming"][number];
};

export function recentActivity(projects: readonly ProjectIntelligence[], limit = 8): ActivityEntry[] {
  return projects
    .flatMap((project) => project.activity.map((event) => ({ project, event })))
    .sort((a, b) => b.event.at.localeCompare(a.event.at))
    .slice(0, limit);
}

export function attentionFindings(projects: readonly ProjectIntelligence[], limit = 6): FindingEntry[] {
  const rank: Record<Finding["severity"], number> = { critical: 0, high: 1, medium: 2, low: 3 };
  return projects
    .flatMap((project) =>
      project.findings
        .filter((finding) => finding.severity === "critical" || finding.severity === "high")
        .map((finding) => ({ project, finding })),
    )
    .sort((a, b) => rank[a.finding.severity] - rank[b.finding.severity] || b.finding.detectedAt.localeCompare(a.finding.detectedAt))
    .slice(0, limit);
}

/** Takes upcoming tasks round-robin so one large plan does not fill the list. */
export function spreadUpcoming(projects: readonly ProjectIntelligence[], limit = 6): UpcomingEntry[] {
  const queues = projects
    .map((project) => ({ project, tasks: [...project.attention.upcoming] }))
    .filter((queue) => queue.tasks.length > 0);
  const result: UpcomingEntry[] = [];
  let cursor = 0;
  while (result.length < limit && queues.some((queue) => queue.tasks.length > 0)) {
    const queue = queues[cursor % queues.length];
    const task = queue.tasks.shift();
    if (task) result.push({ project: queue.project, task });
    cursor += 1;
  }
  return result;
}
