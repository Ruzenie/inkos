import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeStyleDrift } from "../utils/style-drift.js";

async function createBookDir(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  const bookDir = join(root, "book");
  await mkdir(join(bookDir, "story"), { recursive: true });
  await mkdir(join(bookDir, "chapters"), { recursive: true });
  return bookDir;
}

async function writeChapter(
  bookDir: string,
  chapter: number,
  title: string,
  body: string,
): Promise<void> {
  const filename = `${String(chapter).padStart(4, "0")}_${title}.md`;
  await writeFile(
    join(bookDir, "chapters", filename),
    `# 第${chapter}章 ${title}\n\n${body}\n`,
    "utf-8",
  );
}

const CONSISTENT_STYLE = [
  "城门口下着雨。林越压低斗笠，慢慢走进旧巷。风从墙缝里钻出来，带着潮湿的味道。他抬头看了看天色，乌云压得很低。脚下的青石板被雨水洗得发亮。",
  "午后的石街很亮。林越在茶棚外停了一下，看着来来往往的行人。卖糖葫芦的老汉推着车走过。远处传来寺庙的钟声，沉闷而悠长。他转身绕向后院。",
  "夜色像潮水一样漫到院墙根。林越没有立刻翻墙，而是先贴着墙根听了一阵。虫鸣声此起彼伏。月光透过云层洒下来，映得院子里一片银白。",
  "清晨的露水还挂在草叶上。林越蹲在溪边洗了把脸，冰凉的水让他清醒了不少。远处山峦叠翠，雾气还没有散去。他站起身，整理了一下衣衫。",
];

describe("analyzeStyleDrift", () => {
  it("returns no issues when too few chapters exist", async () => {
    const bookDir = await createBookDir("inkos-drift-few-");
    await writeChapter(bookDir, 1, "开始", CONSISTENT_STYLE[0]!);

    try {
      const result = await analyzeStyleDrift({
        bookDir,
        chapterNumber: 2,
        chapterContent: CONSISTENT_STYLE[1]!,
        language: "zh",
      });
      expect(result.issues).toHaveLength(0);
      expect(result.driftScores).toHaveLength(0);
    } finally {
      await rm(join(bookDir, ".."), { recursive: true, force: true });
    }
  });

  it("returns no issues for consistent style chapters", async () => {
    const bookDir = await createBookDir("inkos-drift-consistent-");

    await Promise.all(
      CONSISTENT_STYLE.map((body, i) =>
        writeChapter(bookDir, i + 1, `章${i + 1}`, body),
      ),
    );

    try {
      const newChapter =
        "黄昏的余晖洒在街道上。林越靠在门框边，看着对面铺子的掌柜收摊。几个孩子追逐着跑过街角。巷子里飘来炊烟的气味，夹杂着饭菜的香气。他深吸一口气。";
      const result = await analyzeStyleDrift({
        bookDir,
        chapterNumber: 5,
        chapterContent: newChapter,
        language: "zh",
      });

      const warnings = result.issues.filter(
        (i) => i.severity === "warning" && i.category === "声音漂移",
      );
      expect(warnings).toHaveLength(0);
      expect(result.driftScores.length).toBeGreaterThan(0);
    } finally {
      await rm(join(bookDir, ".."), { recursive: true, force: true });
    }
  });

  it("detects drift when sentence length changes drastically", async () => {
    const bookDir = await createBookDir("inkos-drift-sentence-");

    const shortSentenceChapters = [
      "雨停了。路湿。人少。他走。风冷。门关。灯灭。夜深。月高。狗叫。",
      "天亮。鸟鸣。起床。洗脸。出门。人多。街闹。买菜。回来。做饭。",
      "日落。归家。吃饭。看书。睡觉。梦里。有山。有水。有人。笑了。",
      "风起。叶落。云散。光来。影去。人立。不动。等着。听着。看着。",
    ];

    await Promise.all(
      shortSentenceChapters.map((body, i) =>
        writeChapter(bookDir, i + 1, `章${i + 1}`, body),
      ),
    );

    try {
      const longSentenceChapter =
        "那一天晚上的风特别大，从北边吹来的寒风裹挟着细碎的雪花拍打在窗户上，发出噼里啪啦的声响，林越坐在火炉旁边，手里捧着一碗热汤，看着窗外漫天飞舞的雪花出神。他想起了很多年前在南方生活的日子，那时候天总是很蓝，阳光总是很好，街上总是有很多人在走来走去。他叹了口气，觉得时间过得真快，一转眼就是十年过去了，当初的朋友们也都各奔东西了。他放下汤碗，站起身来，推开门走了出去。外面的雪已经积了厚厚一层，踩上去发出咯吱咯吱的声音。";

      const result = await analyzeStyleDrift({
        bookDir,
        chapterNumber: 5,
        chapterContent: longSentenceChapter,
        language: "zh",
      });

      const driftWarnings = result.issues.filter(
        (i) => i.severity === "warning" && i.category === "声音漂移",
      );
      expect(driftWarnings.length).toBeGreaterThan(0);
      expect(
        driftWarnings.some((i) => i.description.includes("平均句长")),
      ).toBe(true);
    } finally {
      await rm(join(bookDir, ".."), { recursive: true, force: true });
    }
  });

  it("detects deviation from reference style profile", async () => {
    const bookDir = await createBookDir("inkos-drift-ref-");

    await Promise.all(
      CONSISTENT_STYLE.map((body, i) =>
        writeChapter(bookDir, i + 1, `章${i + 1}`, body),
      ),
    );

    const referenceProfile = {
      avgSentenceLength: 5.0,
      sentenceLengthStdDev: 1.0,
      avgParagraphLength: 20,
      paragraphLengthRange: { min: 10, max: 30 },
      vocabularyDiversity: 0.9,
      topPatterns: [],
      rhetoricalFeatures: [],
    };
    await writeFile(
      join(bookDir, "story", "style_profile.json"),
      JSON.stringify(referenceProfile, null, 2),
      "utf-8",
    );

    try {
      const result = await analyzeStyleDrift({
        bookDir,
        chapterNumber: 5,
        chapterContent: CONSISTENT_STYLE[0]!,
        language: "zh",
      });

      const refIssues = result.issues.filter(
        (i) => i.category === "参考风格偏离",
      );
      expect(refIssues.length).toBeGreaterThan(0);
    } finally {
      await rm(join(bookDir, ".."), { recursive: true, force: true });
    }
  });

  it("works with English language setting", async () => {
    const bookDir = await createBookDir("inkos-drift-en-");

    const enChapters = [
      "The rain had stopped. He walked slowly down the cobblestone street. The air smelled of petrichor. A stray cat darted across the alley.",
      "Morning fog hung over the harbor. The fishermen were already at work. Their boats rocked gently in the calm water. Seagulls cried overhead.",
      "The tavern was warm and noisy. He found a corner table and sat down. A barmaid brought him ale without asking. He drank slowly.",
    ];

    await Promise.all(
      enChapters.map((body, i) =>
        writeChapter(bookDir, i + 1, `Ch${i + 1}`, body),
      ),
    );

    try {
      const result = await analyzeStyleDrift({
        bookDir,
        chapterNumber: 4,
        chapterContent:
          "The sun was setting. He leaned against the wall. Birds sang in the distance. The day was ending quietly.",
        language: "en",
      });

      expect(result.currentProfile).toBeDefined();
      expect(result.currentProfile.avgSentenceLength).toBeGreaterThan(0);
      for (const score of result.driftScores) {
        expect(score.dimension).toBeDefined();
        expect(typeof score.zScore).toBe("number");
      }
    } finally {
      await rm(join(bookDir, ".."), { recursive: true, force: true });
    }
  });

  it("respects custom window size", async () => {
    const bookDir = await createBookDir("inkos-drift-window-");

    const chapters = [
      "短句。走了。停了。看了。回了。",
      "又走。又停。又看。又笑。又哭。",
      "再走。再停。再看。再想。再说。",
      "还走。还停。还看。还等。还盼。",
      "继续走。继续停。继续看。继续等。继续盼。",
    ];

    await Promise.all(
      chapters.map((body, i) =>
        writeChapter(bookDir, i + 1, `章${i + 1}`, body),
      ),
    );

    try {
      const result = await analyzeStyleDrift({
        bookDir,
        chapterNumber: 6,
        chapterContent: chapters[0]!,
        language: "zh",
        windowSize: 3,
      });

      expect(result.driftScores.length).toBeGreaterThan(0);
    } finally {
      await rm(join(bookDir, ".."), { recursive: true, force: true });
    }
  });

  it("auto-bootstraps style_profile.json from early chapters", async () => {
    const bookDir = await createBookDir("inkos-drift-bootstrap-");

    await Promise.all(
      CONSISTENT_STYLE.map((body, i) =>
        writeChapter(bookDir, i + 1, `章${i + 1}`, body),
      ),
    );

    const profilePath = join(bookDir, "story", "style_profile.json");

    try {
      // Verify no profile exists yet
      await expect(readFile(profilePath, "utf-8")).rejects.toThrow();

      await analyzeStyleDrift({
        bookDir,
        chapterNumber: 5,
        chapterContent: CONSISTENT_STYLE[0]!,
        language: "zh",
      });

      // Profile should now exist
      const raw = await readFile(profilePath, "utf-8");
      const profile = JSON.parse(raw);
      expect(profile.sourceName).toBe("auto-bootstrap");
      expect(profile.avgSentenceLength).toBeGreaterThan(0);
      expect(profile.vocabularyDiversity).toBeGreaterThan(0);
    } finally {
      await rm(join(bookDir, ".."), { recursive: true, force: true });
    }
  });

  it("does not overwrite user-imported style_profile.json", async () => {
    const bookDir = await createBookDir("inkos-drift-no-overwrite-");

    await Promise.all(
      CONSISTENT_STYLE.map((body, i) =>
        writeChapter(bookDir, i + 1, `章${i + 1}`, body),
      ),
    );

    const profilePath = join(bookDir, "story", "style_profile.json");
    const userProfile = {
      avgSentenceLength: 99,
      sentenceLengthStdDev: 99,
      avgParagraphLength: 99,
      paragraphLengthRange: { min: 99, max: 99 },
      vocabularyDiversity: 0.99,
      topPatterns: [],
      rhetoricalFeatures: [],
      sourceName: "user-imported",
    };
    await writeFile(profilePath, JSON.stringify(userProfile), "utf-8");

    try {
      await analyzeStyleDrift({
        bookDir,
        chapterNumber: 5,
        chapterContent: CONSISTENT_STYLE[0]!,
        language: "zh",
      });

      // Profile should remain unchanged
      const raw = await readFile(profilePath, "utf-8");
      const profile = JSON.parse(raw);
      expect(profile.sourceName).toBe("user-imported");
      expect(profile.avgSentenceLength).toBe(99);
    } finally {
      await rm(join(bookDir, ".."), { recursive: true, force: true });
    }
  });

  it("bootstraps correctly when chapter numbers have gaps", async () => {
    const bookDir = await createBookDir("inkos-drift-gap-");

    // Write chapters 1, 3, 5 (gap: no chapter 2 or 4)
    await Promise.all([
      writeChapter(bookDir, 1, "章1", CONSISTENT_STYLE[0]!),
      writeChapter(bookDir, 3, "章3", CONSISTENT_STYLE[1]!),
      writeChapter(bookDir, 5, "章5", CONSISTENT_STYLE[2]!),
    ]);

    const profilePath = join(bookDir, "story", "style_profile.json");

    try {
      await analyzeStyleDrift({
        bookDir,
        chapterNumber: 6,
        chapterContent: CONSISTENT_STYLE[3]!,
        language: "zh",
      });

      // Should still bootstrap from the 3 available chapters
      const raw = await readFile(profilePath, "utf-8");
      const profile = JSON.parse(raw);
      expect(profile.sourceName).toBe("auto-bootstrap");
    } finally {
      await rm(join(bookDir, ".."), { recursive: true, force: true });
    }
  });
});
