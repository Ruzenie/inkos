/**
 * Statistical voice drift detection — pure text analysis (no LLM).
 *
 * Compares a chapter's style fingerprint against a sliding window of
 * previous chapters (and an optional imported reference profile) to
 * detect when the AI's writing voice drifts from the established norm.
 */

import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { analyzeStyle } from "../agents/style-analyzer.js";
import type { StyleProfile } from "../models/style-profile.js";
import type { AuditIssue } from "../agents/continuity.js";

export interface StyleDriftInput {
  readonly bookDir: string;
  readonly chapterNumber: number;
  readonly chapterContent: string;
  readonly language?: "zh" | "en";
  readonly windowSize?: number;
}

export interface StyleDriftResult {
  readonly issues: ReadonlyArray<AuditIssue>;
  readonly currentProfile: StyleProfile;
  readonly driftScores: ReadonlyArray<DriftScore>;
}

export interface DriftScore {
  readonly dimension: string;
  readonly current: number;
  readonly windowMean: number;
  readonly windowStdDev: number;
  readonly zScore: number;
}

const DEFAULT_WINDOW_SIZE = 10;
const MIN_WINDOW_CHAPTERS = 3;
const Z_SCORE_WARNING_THRESHOLD = 2.0;
const BOOTSTRAP_CHAPTER_THRESHOLD = 3;
const BOOTSTRAP_SOURCE_NAME = "auto-bootstrap";

interface NumericDimension {
  readonly key: string;
  readonly label: { zh: string; en: string };
  readonly extract: (p: StyleProfile) => number;
  readonly minStdDev: number;
}

const NUMERIC_DIMENSIONS: ReadonlyArray<NumericDimension> = [
  {
    key: "avgSentenceLength",
    label: { zh: "平均句长", en: "Avg sentence length" },
    extract: (p) => p.avgSentenceLength,
    minStdDev: 3,
  },
  {
    key: "sentenceLengthStdDev",
    label: { zh: "句长标准差", en: "Sentence length std dev" },
    extract: (p) => p.sentenceLengthStdDev,
    minStdDev: 2,
  },
  {
    key: "avgParagraphLength",
    label: { zh: "平均段落长度", en: "Avg paragraph length" },
    extract: (p) => p.avgParagraphLength,
    minStdDev: 15,
  },
  {
    key: "vocabularyDiversity",
    label: { zh: "词汇多样性(TTR)", en: "Vocabulary diversity (TTR)" },
    extract: (p) => p.vocabularyDiversity,
    minStdDev: 0.05,
  },
];

export async function analyzeStyleDrift(
  input: StyleDriftInput,
): Promise<StyleDriftResult> {
  const language = input.language ?? "zh";
  const windowSize = input.windowSize ?? DEFAULT_WINDOW_SIZE;
  const issues: AuditIssue[] = [];
  const driftScores: DriftScore[] = [];

  const currentProfile = analyzeStyle(input.chapterContent);

  const previousBodies = await loadPreviousChapterBodies(
    input.bookDir,
    input.chapterNumber,
    windowSize,
  );

  if (previousBodies.length < MIN_WINDOW_CHAPTERS) {
    return { issues, currentProfile, driftScores };
  }

  const windowProfiles = previousBodies.map((body) => analyzeStyle(body));

  for (const dim of NUMERIC_DIMENSIONS) {
    const values = windowProfiles.map((p) => dim.extract(p));
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    const stdDev = Math.sqrt(
      values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length,
    );

    const current = dim.extract(currentProfile);

    const effectiveStdDev = Math.max(stdDev, dim.minStdDev);

    const zScore = (current - mean) / effectiveStdDev;

    driftScores.push({
      dimension: dim.key,
      current: round(current, 3),
      windowMean: round(mean, 3),
      windowStdDev: round(stdDev, 3),
      zScore: round(zScore, 2),
    });

    if (Math.abs(zScore) >= Z_SCORE_WARNING_THRESHOLD) {
      const direction = zScore > 0 ? "↑" : "↓";
      const label = dim.label[language];
      issues.push({
        severity: "warning",
        category: language === "en" ? "Voice Drift" : "声音漂移",
        description:
          language === "en"
            ? `${label} drifted ${direction} (z=${zScore.toFixed(2)}): current ${round(current, 2)} vs window avg ${round(mean, 2)}±${round(stdDev, 2)}`
            : `${label}偏移${direction}（z=${zScore.toFixed(2)}）：当前${round(current, 2)}，窗口均值${round(mean, 2)}±${round(stdDev, 2)}`,
        suggestion:
          language === "en"
            ? `The writing style metric "${label}" has deviated significantly from the recent ${windowProfiles.length}-chapter baseline. Check whether the prose rhythm has changed unintentionally.`
            : `"${label}"相对近${windowProfiles.length}章基线出现显著偏移，检查行文节奏是否发生了非预期变化。`,
      });
    }
  }

  // Auto-bootstrap: if no style_profile.json exists and we have enough
  // chapters, generate one from the early chapters as an anchor point.
  if (previousBodies.length >= BOOTSTRAP_CHAPTER_THRESHOLD) {
    await bootstrapStyleProfile(input.bookDir, previousBodies);
  }

  // Reference profile comparison
  const referenceIssues = await compareAgainstReference(
    input.bookDir,
    currentProfile,
    language,
  );
  issues.push(...referenceIssues);

  return { issues, currentProfile, driftScores };
}

async function bootstrapStyleProfile(
  bookDir: string,
  chapterBodies: ReadonlyArray<string>,
): Promise<void> {
  const profilePath = join(bookDir, "story", "style_profile.json");

  try {
    await readFile(profilePath, "utf-8");
    return;
  } catch {
    // No existing profile — proceed with bootstrap.
  }

  // Use the earliest chapters available, not the sliding window tail.
  const earlyBodies = await loadPreviousChapterBodies(
    bookDir,
    BOOTSTRAP_CHAPTER_THRESHOLD + 1,
    BOOTSTRAP_CHAPTER_THRESHOLD,
  );
  if (earlyBodies.length < BOOTSTRAP_CHAPTER_THRESHOLD) return;

  const combined = earlyBodies.join("\n\n");
  const profile = analyzeStyle(combined, BOOTSTRAP_SOURCE_NAME);
  await writeFile(profilePath, JSON.stringify(profile, null, 2), "utf-8");
}

async function compareAgainstReference(
  bookDir: string,
  currentProfile: StyleProfile,
  language: "zh" | "en",
): Promise<AuditIssue[]> {
  const issues: AuditIssue[] = [];

  let refProfile: StyleProfile;
  try {
    const raw = await readFile(
      join(bookDir, "story", "style_profile.json"),
      "utf-8",
    );
    refProfile = JSON.parse(raw) as StyleProfile;
  } catch {
    return issues;
  }

  const REF_DEVIATION_THRESHOLDS: Record<string, number> = {
    avgSentenceLength: 0.5,
    sentenceLengthStdDev: 0.6,
    avgParagraphLength: 0.5,
    vocabularyDiversity: 0.3,
  };

  for (const dim of NUMERIC_DIMENSIONS) {
    const current = dim.extract(currentProfile);
    const ref = dim.extract(refProfile);
    if (ref < 1e-9) continue;

    const relativeDeviation = Math.abs(current - ref) / ref;
    const threshold = REF_DEVIATION_THRESHOLDS[dim.key] ?? 0.5;

    if (relativeDeviation >= threshold) {
      const label = dim.label[language];
      issues.push({
        severity: "info",
        category:
          language === "en" ? "Reference Style Deviation" : "参考风格偏离",
        description:
          language === "en"
            ? `${label} deviates ${(relativeDeviation * 100).toFixed(0)}% from imported reference (current: ${round(current, 2)}, reference: ${round(ref, 2)})`
            : `${label}偏离导入参考风格${(relativeDeviation * 100).toFixed(0)}%（当前：${round(current, 2)}，参考：${round(ref, 2)}）`,
        suggestion:
          language === "en"
            ? `The writing has diverged from the imported style fingerprint on "${label}". Consider whether the current style better serves the story or needs correction.`
            : `行文在"${label}"维度上偏离了导入的风格指纹，请评估当前风格是否更适合故事需要。`,
      });
    }
  }

  return issues;
}

async function loadPreviousChapterBodies(
  bookDir: string,
  currentChapter: number,
  limit: number,
): Promise<string[]> {
  const chaptersDir = join(bookDir, "chapters");
  try {
    const files = await readdir(chaptersDir);
    const previousFiles = files
      .map((file) => ({
        file,
        chapter: Number.parseInt(file.slice(0, 4), 10),
      }))
      .filter(
        (entry) =>
          Number.isFinite(entry.chapter) &&
          entry.chapter < currentChapter &&
          entry.file.endsWith(".md"),
      )
      .sort((left, right) => left.chapter - right.chapter)
      .slice(-limit);

    return Promise.all(
      previousFiles.map(async (entry) => {
        const raw = await readFile(join(chaptersDir, entry.file), "utf-8");
        return stripChapterHeading(raw);
      }),
    );
  } catch {
    return [];
  }
}

function stripChapterHeading(content: string): string {
  return content.replace(/^#[^\n]*\n+/, "").trim();
}

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}
