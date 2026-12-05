#!/usr/bin/env node
// プレミアリーグの日程更新（FPL公式データ方式・Node 18+ / 依存なし / APIキー不要）
//
// Fantasy Premier League 公式APIの fixtures を定期保存している GitHub リポジトリ
//   https://github.com/vaastav/Fantasy-Premier-League  (data/<season>/fixtures.csv, teams.csv)
// から、放送編成反映済みのキックオフ日時(UTC)と消化状況を取り込む。GitHub に届けば動く。
// スコアは読み捨てて保存しない（ネタバレ防止）。
//
//   node scripts/update-pl-fpl.mjs            # 取得して反映
//   node scripts/update-pl-fpl.mjs --dry      # 反映せず差分だけ表示
//   node scripts/update-pl-fpl.mjs --dir=path # 取得済みの fixtures.csv / teams.csv がある場所を使う
//
// ルール: 同一節の7試合以上が同一キックオフで並ぶ節は「放送編成前の仮時刻」とみなし、日付だけ追随して時刻未定(tbd)にする。

import * as fs from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { JA, buildIndex, matchTeam, loadData, saveData } from "./lib/teams.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DATA = join(ROOT, "data", "matches.js");
const args = Object.fromEntries(process.argv.slice(2).map(a => { const m = a.match(/^--([^=]+)(?:=(.*))?$/); return m ? [m[1], m[2] ?? true] : [a, true]; }));
const SEASON = "2026-27";
const BASE = `https://raw.githubusercontent.com/vaastav/Fantasy-Premier-League/master/data/${SEASON}`;
const BULK_MIN = 7;

async function get(name) {
  if (args.dir) return fs.readFileSync(join(String(args.dir), name), "utf8");
  try { return execFileSync("curl", ["-sS", "--fail", "--max-time", "60", `${BASE}/${name}`], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }); }
  catch (e) {
    if (e.code !== "ENOENT") throw new Error(`取得失敗 ${name}: ${String(e.stderr || e.message).trim().slice(0, 160)}`);
    const res = await fetch(`${BASE}/${name}`); if (!res.ok) throw new Error(`HTTP ${res.status}`); return await res.text();
  }
}
// 引用符つきフィールド（stats 列にカンマを含む）に対応した最小CSVパーサ
function parseCsv(text) {
  const rows = []; let row = [], cur = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(cur); cur = ""; }
    else if (c === "\n") { row.push(cur); rows.push(row); row = []; cur = ""; }
    else if (c !== "\r") cur += c;
  }
  if (cur !== "" || row.length) { row.push(cur); rows.push(row); }
  const head = rows.shift();
  return rows.filter(r => r.length === head.length).map(r => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}
const fmtJst = utc => new Date(new Date(utc).getTime() + 9 * 3600e3).toISOString().slice(0, 16).replace("T", " ");

const fixtures = parseCsv(await get("fixtures.csv"));
const teamName = Object.fromEntries(parseCsv(await get("teams.csv")).map(t => [t.id, t.name]));
const data = loadData(DATA, fs);
const mine = data.matches.filter(m => m.league === "PL");
const jaSet = new Set(mine.flatMap(m => [m.home, m.away]));
const index = buildIndex(Object.entries(JA).filter(([, ja]) => jaSet.has(ja)).map(([en]) => en));
const toJa = id => { const en = matchTeam(index, teamName[id] || ""); return en ? JA[en] : null; };
const byKey = new Map(mine.map(m => [`${m.home}|${m.away}`, m]));

// 一括仮時刻の節を特定
const perEvent = new Map();
for (const f of fixtures) { const k = `${f.event}|${f.kickoff_time}`; perEvent.set(k, (perEvent.get(k) || 0) + 1); }
const now = Date.now();
const report = []; let matched = 0, unresolved = 0, confirmed = 0, changed = 0, bulk = 0, fin = 0, nokick = 0, mdDiff = 0;
const lastFinished = fixtures.filter(f => f.finished === "True").map(f => f.kickoff_time).sort().pop();
for (const f of fixtures) {
  const home = toJa(f.team_h), away = toJa(f.team_a);
  const m = home && away && byKey.get(`${home}|${away}`);
  if (!m) { unresolved++; report.push(`  !! 照合不可: ${teamName[f.team_h]} v ${teamName[f.team_a]}`); continue; }
  matched++;
  if (f.event && Number(f.event) !== m.matchday) mdDiff++;
  if (!f.kickoff_time) { nokick++; continue; }
  const utc = new Date(f.kickoff_time).toISOString().replace(".000Z", "Z");
  const provisional = (perEvent.get(`${f.event}|${f.kickoff_time}`) || 0) >= BULK_MIN;
  if (provisional) { bulk++; if (m.tbd) m.utc = utc; }           // 仮時刻: 既存が未定なら日付だけ追随
  else {
    if (m.tbd || m.dateTBD) confirmed++;
    else if (m.utc !== utc) { changed++; if (new Date(utc).getTime() > now) report.push(`  変更: 第${m.matchday}節 ${m.home} vs ${m.away}: ${fmtJst(m.utc)} → ${fmtJst(utc)}`); }
    m.utc = utc; delete m.tbd; delete m.dateTBD;
  }
  if (f.finished === "True") { m.status = "FINISHED"; fin++; }
  delete m.score;
}
console.log(`PL(FPL): ${fixtures.length}件 / 照合 ${matched}/${mine.length} / 新たに時刻確定 ${confirmed} / 確定時刻の変更 ${changed} / 仮時刻の節 ${bulk} / 終了 ${fin} / キックオフ未定 ${nokick} / 節番号の相違 ${mdDiff}`);
console.log(`  データの鮮度: 終了済みの最終キックオフ = ${lastFinished || "なし"}（これ以降の変更は未反映の可能性）`);
if (report.length) console.log(report.join("\n"));
if (unresolved) { console.error("✖ 照合できない試合があるため書き込みません。"); process.exit(2); }
if (args.dry) { console.log("(--dry: 書き込みなし)"); process.exit(0); }
saveData(DATA, fs, data);
console.log(`✔ ${DATA} を更新`);
