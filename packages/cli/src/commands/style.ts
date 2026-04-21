import { Command } from "commander";
import { StateManager, analyzeStyle, analyzeStyleDrift, PipelineRunner } from "@actalk/inkos-core";
import { loadConfig, buildPipelineConfig, findProjectRoot, resolveBookId, log, logError } from "../utils.js";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";

export const styleCommand = new Command("style")
  .description("Style fingerprint analysis and import");

styleCommand
  .command("analyze")
  .description("Analyze a text file and extract style profile")
  .argument("<file>", "Text file to analyze")
  .option("--name <name>", "Source name for the profile")
  .option("--json", "Output JSON only")
  .action(async (file: string, opts) => {
    try {
      const text = await readFile(resolve(file), "utf-8");
      const profile = analyzeStyle(text, opts.name ?? file);

      if (opts.json) {
        log(JSON.stringify(profile, null, 2));
      } else {
        log("Style Profile:");
        log(`  Source: ${profile.sourceName ?? "unknown"}`);
        log(`  Avg sentence length: ${profile.avgSentenceLength} chars`);
        log(`  Sentence length std dev: ${profile.sentenceLengthStdDev}`);
        log(`  Avg paragraph length: ${profile.avgParagraphLength} chars`);
        log(`  Paragraph range: ${profile.paragraphLengthRange.min}-${profile.paragraphLengthRange.max} chars`);
        log(`  Vocabulary diversity (TTR): ${profile.vocabularyDiversity}`);
        if (profile.topPatterns.length > 0) {
          log(`  Top patterns: ${profile.topPatterns.join(", ")}`);
        }
        if (profile.rhetoricalFeatures.length > 0) {
          log(`  Rhetorical features: ${profile.rhetoricalFeatures.join(", ")}`);
        }
      }
    } catch (e) {
      logError(`Analysis failed: ${e}`);
      process.exit(1);
    }
  });

styleCommand
  .command("import")
  .description("Import style profile + generate style guide (LLM) into a book")
  .argument("<file>", "Text file to analyze and import")
  .argument("[book-id]", "Book ID (auto-detected if only one book)")
  .option("--name <name>", "Source name for the profile")
  .option("--stats-only", "Only save statistical profile, skip LLM style guide generation")
  .option("--json", "Output JSON")
  .action(async (file: string, bookIdArg: string | undefined, opts) => {
    try {
      const root = findProjectRoot();
      const bookId = await resolveBookId(bookIdArg, root);
      const state = new StateManager(root);
      const bookDir = state.bookDir(bookId);

      const text = await readFile(resolve(file), "utf-8");
      const profile = analyzeStyle(text, opts.name ?? file);

      const storyDir = join(bookDir, "story");
      await mkdir(storyDir, { recursive: true });
      await writeFile(
        join(storyDir, "style_profile.json"),
        JSON.stringify(profile, null, 2),
        "utf-8",
      );

      if (!opts.json) log(`Statistical profile saved (TTR: ${profile.vocabularyDiversity})`);

      // LLM-powered style guide generation
      if (!opts.statsOnly) {
        if (!opts.json) log("Generating qualitative style guide via LLM...");
        const config = await loadConfig();
        const pipeline = new PipelineRunner(buildPipelineConfig(config, root));
        await pipeline.generateStyleGuide(bookId, text, opts.name ?? file);
        if (!opts.json) log("Style guide (style_guide.md) generated.");
      }

      if (opts.json) {
        log(JSON.stringify({
          bookId,
          file,
          statsProfile: `story/style_profile.json`,
          styleGuide: opts.statsOnly ? null : `story/style_guide.md`,
        }, null, 2));
      } else {
        log(`Style imported to "${bookId}" from "${file}"`);
      }
    } catch (e) {
      if (opts.json) {
        log(JSON.stringify({ error: String(e) }));
      } else {
        logError(`Import failed: ${e}`);
      }
      process.exit(1);
    }
  });

styleCommand
  .command("drift")
  .description("Detect statistical voice drift across chapters (no LLM cost)")
  .argument("[book-id]", "Book ID (auto-detected if only one book)")
  .option("--window <n>", "Number of recent chapters to compare against", "10")
  .option("--json", "Output JSON")
  .action(async (bookIdArg: string | undefined, opts) => {
    try {
      const root = findProjectRoot();
      const bookId = await resolveBookId(bookIdArg, root);
      const state = new StateManager(root);
      const bookDir = state.bookDir(bookId);
      const book = await state.loadBookConfig(bookId);
      const chapters = await state.loadChapterIndex(bookId);

      if (chapters.length === 0) {
        logError("No chapters found.");
        process.exit(1);
      }

      const lastChapter = chapters
        .filter((ch) => ch.status !== "pending")
        .sort((a, b) => a.number - b.number)
        .at(-1);

      if (!lastChapter) {
        logError("No written chapters found.");
        process.exit(1);
      }

      const paddedNum = String(lastChapter.number).padStart(4, "0");
      const chaptersDir = join(bookDir, "chapters");
      const { readdir } = await import("node:fs/promises");
      const files = await readdir(chaptersDir);
      const chapterFile = files.find((f) => f.startsWith(paddedNum) && f.endsWith(".md"));
      if (!chapterFile) {
        logError(`Chapter file not found for chapter ${lastChapter.number}.`);
        process.exit(1);
      }

      const chapterContent = await readFile(join(chaptersDir, chapterFile), "utf-8");
      const language = book.lang === "en" ? "en" : "zh";

      const result = await analyzeStyleDrift({
        bookDir,
        chapterNumber: lastChapter.number,
        chapterContent,
        language,
        windowSize: Number.parseInt(opts.window, 10) || 10,
      });

      if (opts.json) {
        log(JSON.stringify(result, null, 2));
      } else {
        log(`Style Drift Report — Chapter ${lastChapter.number} (book: ${bookId})`);
        log("");

        if (result.driftScores.length === 0) {
          log("  Not enough chapters for drift analysis (minimum 3 required).");
        } else {
          log("  Dimension Scores:");
          for (const score of result.driftScores) {
            const flag = Math.abs(score.zScore) >= 2.0 ? " ⚠" : "";
            log(`    ${score.dimension}: z=${score.zScore} (current: ${score.current}, window: ${score.windowMean}±${score.windowStdDev})${flag}`);
          }
        }

        log("");
        if (result.issues.length === 0) {
          log("  No drift issues detected.");
        } else {
          log(`  Issues (${result.issues.length}):`);
          for (const issue of result.issues) {
            log(`    [${issue.severity}] ${issue.category}: ${issue.description}`);
            log(`      → ${issue.suggestion}`);
          }
        }
      }
    } catch (e) {
      if (opts.json) {
        log(JSON.stringify({ error: String(e) }));
      } else {
        logError(`Drift analysis failed: ${e}`);
      }
      process.exit(1);
    }
  });