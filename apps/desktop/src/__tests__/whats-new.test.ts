/** Janela "Novidades": que notas aparecem depois de uma actualização. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CHANGELOG, type ReleaseNotes } from "../content/changelog";
import { compareVersions, notesToShow } from "../shared/whatsNew";

const n = (version: string): ReleaseNotes => ({ version, date: "2026-11-29", summary: `v${version}`, features: ["a"], fixes: [] });
const LOG = [n("1.2.12"), n("1.2.11"), n("1.2.10"), n("1.2.9")];

describe("compareVersions", () => {
  test("compara números, não texto (1.2.10 é mais recente do que 1.2.9)", () => {
    expect(compareVersions("1.2.10", "1.2.9")).toBeGreaterThan(0);
    expect(compareVersions("1.2.9", "1.2.10")).toBeLessThan(0);
    expect(compareVersions("1.3.0", "1.2.99")).toBeGreaterThan(0);
    expect(compareVersions("1.2.11", "1.2.11")).toBe(0);
  });
});

describe("notesToShow", () => {
  test("actualizou uma versão: só as notas dessa versão", () => {
    expect(notesToShow("1.2.11", "1.2.12", LOG).map((x) => x.version)).toEqual(["1.2.12"]);
  });
  test("saltou versões: vê todas as que perdeu, da mais recente para a mais antiga", () => {
    expect(notesToShow("1.2.9", "1.2.12", LOG).map((x) => x.version)).toEqual(["1.2.12", "1.2.11", "1.2.10"]);
  });
  test("já viu esta versão (ou abriu depois de voltar atrás): nada", () => {
    expect(notesToShow("1.2.12", "1.2.12", LOG)).toEqual([]);
    expect(notesToShow("1.2.12", "1.2.11", LOG)).toEqual([]);
  });
  test("primeira vez com esta janela (quem vem da 1.2.11 não tem registo): só a versão actual", () => {
    expect(notesToShow(null, "1.2.12", LOG).map((x) => x.version)).toEqual(["1.2.12"]);
  });
  test("nunca mostra notas de versões futuras", () => {
    expect(notesToShow("1.2.9", "1.2.10", LOG).map((x) => x.version)).toEqual(["1.2.10"]);
  });
});

describe("changelog", () => {
  test("a versão do package.json tem notas (não se publica uma versão sem as escrever)", () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "package.json"), "utf8"));
    expect(CHANGELOG.map((x) => x.version)).toContain(pkg.version);
  });
  test("ordenado da mais recente para a mais antiga, sem versões repetidas e com conteúdo", () => {
    const versions = CHANGELOG.map((x) => x.version);
    expect([...versions].sort((a, b) => compareVersions(b, a))).toEqual(versions);
    expect(new Set(versions).size).toBe(versions.length);
    for (const x of CHANGELOG) {
      expect(x.summary.length).toBeGreaterThan(10);
      expect(x.features.length + x.fixes.length).toBeGreaterThan(0);
      expect(x.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });
});
