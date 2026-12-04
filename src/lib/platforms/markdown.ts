import type { ChecklistItem, ParsedDocument } from "./types";

const CHECKBOX = /^\s*[-*+]\s+\[([ xX])\]\s+(.+?)\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const WAITING =
  /(waiting on|waiting for|blocked by|blocked on|requires? (?:the )?(?:credentials?|secrets?|access|approval|input)|awaiting (?:input|approval|access|credentials)|needs? (?:credentials?|access|approval)|pending approval|not configured)/i;

/** Removes markdown decoration while keeping the readable task text. */
export function normalizeTaskText(value: string): string {
  return value
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`/g, "")
    .replace(/[*_>#]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Stable key used to de-duplicate the same task across plan.md and ROADMAP.md. */
export function taskKey(value: string): string {
  return normalizeTaskText(value)
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const STOPWORDS = new Set([
  "add", "adds", "added", "and", "the", "for", "with", "from", "into", "that", "this", "these", "those",
  "task", "tasks", "item", "items", "work", "use", "using", "via", "per", "all", "any", "new", "next",
  "update", "updates", "updated", "improve", "improves", "improved", "implement", "implements", "implemented",
  "support", "supports", "create", "creates", "created", "build", "builds", "make", "makes", "ensure",
  "define", "defined", "review", "reviews", "keep", "keeps", "should", "must", "will", "when", "where",
  "have", "has", "been", "are", "was", "were", "not", "don", "does", "did", "can", "may", "one", "two",
  "more", "less", "than", "then", "also", "only", "each", "every", "other", "over", "under", "before",
  "after", "about", "across", "within", "without", "properly", "correctly", "existing", "currently",
  "project", "app", "application", "page", "pages", "file", "files", "code", "flow", "feature", "features",
]);

/** Meaningful words from a task, used to look for implementation evidence. */
export function taskTokens(value: string): string[] {
  const words = normalizeTaskText(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .map((word) => (word.length > 4 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word))
    .filter((word) => word.length >= 4 && !STOPWORDS.has(word));
  return [...new Set(words)].slice(0, 8);
}

export function parsePlanMarkdown(markdown: string, document = ""): ParsedDocument {
  const lines = markdown.split(/\r?\n/);
  const checklists: ChecklistItem[] = [];
  const sections: string[] = [];
  const waitingMarkers: string[] = [];
  let section = "General";

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const heading = HEADING.exec(line);
    if (heading) {
      section = normalizeTaskText(heading[2]).slice(0, 120) || "General";
      if (!sections.includes(section)) sections.push(section);
      continue;
    }
    const item = CHECKBOX.exec(line);
    if (item) {
      const text = normalizeTaskText(item[2]).slice(0, 300);
      if (text) {
        checklists.push({
          text,
          checked: item[1].toLowerCase() === "x",
          section,
          line: index + 1,
          document,
        });
      }
      continue;
    }
    const plain = normalizeTaskText(line);
    if (plain.length > 3 && WAITING.test(plain)) {
      const marker = `${section}: ${plain.slice(0, 180)}`;
      if (!waitingMarkers.includes(marker)) waitingMarkers.push(marker);
    }
  }

  return { checklists, sections, waitingMarkers };
}

/** Keeps the first occurrence of each task and preserves plan document order. */
export function dedupeTasks(tasks: readonly ChecklistItem[]): ChecklistItem[] {
  const seen = new Set<string>();
  const result: ChecklistItem[] = [];
  for (const task of tasks) {
    const key = taskKey(`${task.section} ${task.text}`);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(task);
  }
  return result;
}

const PLANNED_SECTION = /(plan|next|upcoming|roadmap|todo|to do|backlog|phase|milestone|remaining|future)/i;
const CLOSED_SECTION = /(completed|done|shipped|finished|history|change log|changelog)/i;

/** Unchecked work, preferring explicitly planned/upcoming sections. */
export function upcomingTasks(tasks: readonly ChecklistItem[], limit = 8): ChecklistItem[] {
  const open = tasks.filter((task) => !task.checked);
  const planned = open.filter((task) => PLANNED_SECTION.test(task.section) && !CLOSED_SECTION.test(task.section));
  return (planned.length ? planned : open).slice(0, limit);
}
