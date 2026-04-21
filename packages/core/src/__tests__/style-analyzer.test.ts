import { describe, it, expect } from "vitest";
import { analyzeStyle } from "../agents/style-analyzer.js";

describe("analyzeStyle", () => {
  const sampleText = [
    "陈风一脚踩碎了脚下的石板。碎石飞溅，打在旁边的墙壁上发出清脆的声响。他低头看了一眼，嘴角微微上扬。",
    "",
    "\"谁？\"他低喝一声，手已经按上了腰间的刀柄。指尖触到冰凉的金属，心跳稍微稳了一些。",
    "",
    "黑暗中，一双眼睛正盯着他。那目光冰冷得像冬夜的寒风，带着审视和一丝不易察觉的警惕。来者不善。但陈风并不怕。他经历过比这更恶劣的处境。比这更危险的对手。他攥紧了刀柄，朝着那双眼睛走了过去。脚步声在空旷的巷子里回荡。",
  ].join("\n");

  it("calculates sentence length statistics", () => {
    const profile = analyzeStyle(sampleText);
    expect(profile.avgSentenceLength).toBeGreaterThan(0);
    expect(profile.sentenceLengthStdDev).toBeGreaterThan(0);
  });

  it("calculates paragraph length statistics", () => {
    const profile = analyzeStyle(sampleText);
    expect(profile.avgParagraphLength).toBeGreaterThan(0);
    expect(profile.paragraphLengthRange.min).toBeGreaterThan(0);
    expect(profile.paragraphLengthRange.max).toBeGreaterThanOrEqual(profile.paragraphLengthRange.min);
  });

  it("calculates vocabulary diversity", () => {
    const profile = analyzeStyle(sampleText);
    expect(profile.vocabularyDiversity).toBeGreaterThan(0);
    expect(profile.vocabularyDiversity).toBeLessThanOrEqual(1);
  });

  it("includes source name when provided", () => {
    const profile = analyzeStyle(sampleText, "测试来源");
    expect(profile.sourceName).toBe("测试来源");
  });

  it("includes analyzed timestamp", () => {
    const profile = analyzeStyle(sampleText);
    expect(profile.analyzedAt).toBeDefined();
  });

  it("handles empty text", () => {
    const profile = analyzeStyle("");
    expect(profile.avgSentenceLength).toBe(0);
    expect(profile.avgParagraphLength).toBe(0);
    expect(profile.vocabularyDiversity).toBe(0);
  });

  it("detects top patterns from repeated sentence openings", () => {
    const repetitiveText = [
      "他看着远方。他看着山峰。他看着大海。他看着天空。",
      "",
      "风在吹。雨在下。",
    ].join("\n");

    const profile = analyzeStyle(repetitiveText);
    // "他看" should be detected as a top pattern
    const hasHeKan = profile.topPatterns.some((p) => p.includes("他看"));
    expect(hasHeKan).toBe(true);
  });

  it("splits sentences on English punctuation", () => {
    const enText = "The rain stopped. He walked down the street. Birds sang overhead.";
    const profile = analyzeStyle(enText);
    // 3 sentences, avg length should reflect short English sentences
    expect(profile.avgSentenceLength).toBeGreaterThan(0);
    expect(profile.avgSentenceLength).toBeLessThan(30);
  });

  it("handles mixed Chinese-English text", () => {
    const mixedText = [
      '"Stop!" 他大喝一声。对方顿时僵住了。',
      "",
      'He muttered "impossible." 然后转身离开了。风吹过空旷的街道。',
    ].join("\n");
    const profile = analyzeStyle(mixedText);
    expect(profile.avgSentenceLength).toBeGreaterThan(0);
    expect(profile.vocabularyDiversity).toBeGreaterThan(0);
  });

  it("splits on ellipsis as sentence boundary", () => {
    const text = "他看着远方……一切都结束了。她低声说道。";
    const profile = analyzeStyle(text);
    // Should produce 3 sentences, not 1
    expect(profile.avgSentenceLength).toBeLessThan(text.length);
  });

  it("excludes all punctuation from TTR calculation", () => {
    const punctuationHeavy = '他说："好的。"——然后走了……（默默地）【离开】、「再见」';
    const profile = analyzeStyle(punctuationHeavy);
    // TTR should only count actual characters, not punctuation
    // With punctuation stripped, diversity should be high for short unique text
    expect(profile.vocabularyDiversity).toBeGreaterThan(0.5);
  });

  it("does not count trailing quotes as separate sentences", () => {
    const dialogue = '他说："你不要过来。"她答道："为什么。"然后沉默了。';
    const profile = analyzeStyle(dialogue);
    // Trailing " after 。 should not become a 1-char "sentence"
    expect(profile.avgSentenceLength).toBeGreaterThan(2);
  });
});
