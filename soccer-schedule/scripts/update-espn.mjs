#!/usr/bin/env node
// 全7大会の日程更新（ESPN 公開スコアボードAPI方式・Node 18+ / 依存なし / APIキー不要）
//
//   node scripts/update-espn.mjs                 # 取得して data/matches.js を更新
//   node scripts/update-espn.mjs --dry           # 取得と照合だけ行い、書き込まない
//   node scripts/update-espn.mjs --leagues=PL,J1 # 対象を絞る
//   node scripts/update-espn.mjs --save-raw=dir  # 取得した生JSON(スコア除去済み)を dir に保存
//   node scripts/update-espn.mjs --load-raw=dir  # 保存済みの生JSONから再実行（オフライン検証用）
//
// 取得元: https://site.api.espn.com/apis/site/v2/sports/soccer/<slug>/scoreboard
//   eng.1=プレミア / esp.1=ラリーガ / ita.1=セリエＡ / ger.1=ブンデス / fra.1=リーグアン / jpn.1=Ｊ１ / jpn.2=Ｊ２(札幌のみ)
//
// 反映する内容:
//   - キックオフ日時（放送編成で確定した個別時刻）
//   - 消化状況（終了・延期・中止）。スコアは絶対に保存しない（ネタバレ防止）
// 反映しない内容: 節番号・クラブ名・会場（既存データを維持。対戦カードはホーム/アウェイの組で一意に照合）
//
// 「時刻未定」の判定:
//   - ESPN が timeValid:false とした試合
//   - 欧州: 3週間以上先で、同一節の7試合以上が同一キックオフで並ぶ「一括仮時刻」
//   - Ｊ: 日本時間 0:00〜8:59 開始という有り得ない時刻（仮置き）
// Ｊリーグは公式発表が正。ESPN からは「終了・延期」の状態だけを取り込み、キックオフ日時は自動では書き換えない:
//   - 既存の確定時刻と食い違う試合 → 「食い違い」としてレポート
//   - 既存が時刻未定で ESPN に時刻がある試合 → 「要公式確認」としてレポート
// 公式サイトで確認できたものを data/corrections/*.json に記録し apply-corrections.mjs で反映する
// （--prefer-espn を付けると Ｊリーグも ESPN の日時をそのまま反映）。

import * as fs from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { JA, buildIndex, matchTeam, jNameFromEn, loadData, saveData } from "./lib/teams.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DATA = join(ROOT, "data", "matches.js");
const args = Object.fromEntries(process.argv.slice(2).map(a => { const m = a.match(/^--([^=]+)(?:=(.*))?$/); return m ? [m[1], m[2] ?? true] : [a, true]; }));

const LEAGUES = [
  { id: "PL", slug: "eng.1", kind: "eu" }, { id: "PD", slug: "esp.1", kind: "eu" }, { id: "SA", slug: "ita.1", kind: "eu" },
  { id: "BL1", slug: "ger.1", kind: "eu" }, { id: "FL1", slug: "fra.1", kind: "eu" },
  { id: "J1", slug: "jpn.1", kind: "j" }, { id: "J2", slug: "jpn.2", kind: "j", only: "北海道コンサドーレ札幌" },
].filter(l => !args.leagues || String(args.leagues).split(",").includes(l.id));
const MONTHS = ["202608", "202609", "202610", "202611", "202612", "202701", "202702", "202703", "202704", "202705", "202706"];
const BULK_MIN = 7, BULK_HORIZON_MS = 21 * 86400e3;

// ---- HTTP（プロキシ環境でも動くよう curl を優先。無ければ fetch）----
async function httpGet(url) {
  try {
    return execFileSync("curl", ["-sS", "--fail", "--compressed", "--max-time", "60", "-H", "Accept: application/json", url],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    if (e.code !== "ENOENT") throw new Error(`curl 失敗: ${String(e.stderr || e.message).trim().slice(0, 200)}`);
    const res = await fetch(url, { headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  }
}
const lastDay = ym => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(4, 6)), 0)).getUTCDate();

// ---- ESPNイベント → 最小限の形（スコアは取り出さない）----
function slim(json) {
  const out = [];
  for (const ev of json.events || []) {
    const c = (ev.competitions || [])[0] || {};
    const comp = c.competitors || [];
    const h = comp.find(x => x.homeAway === "home"), a = comp.find(x => x.homeAway === "away");
    if (!h || !a) continue;
    const st = ((c.status || ev.status || {}).type) || {};
    const d = new Date(c.date || ev.date);
    if (isNaN(d)) continue;
    out.push({
      id: String(ev.id), utc: d.toISOString().replace(".000Z", "Z"),
      timeValid: c.timeValid !== false && ev.timeValid !== false,
      home: h.team?.displayName || h.team?.name || "", away: a.team?.displayName || a.team?.name || "",
      status: st.name || "", completed: !!st.completed, state: st.state || "",
    });
  }
  return out;
}
async function fetchLeague(lg) {
  if (args["load-raw"]) return JSON.parse(fs.readFileSync(join(String(args["load-raw"]), `espn-${lg.id}.json`), "utf8"));
  const byId = new Map();
  for (const ym of MONTHS) {
    const url = `https://site.api.espn.com/apis/site/v2/sports/soccer/${lg.slug}/scoreboard?dates=${ym}01-${ym}${lastDay(ym)}&limit=500`;
    const text = await httpGet(url);
    for (const e of slim(JSON.parse(text))) byId.set(e.id, e);
  }
  const events = [...byId.values()].sort((a, b) => a.utc.localeCompare(b.utc));
  if (args["save-raw"]) {
    fs.mkdirSync(String(args["save-raw"]), { recursive: true });
    fs.writeFileSync(join(String(args["save-raw"]), `espn-${lg.id}.json`), JSON.stringify(events, null, 1));
  }
  return events;
}

const jstHour = utc => (new Date(utc).getUTCHours() + 9) % 24;
const fmtJst = utc => { const d = new Date(new Date(utc).getTime() + 9 * 3600e3); return d.toISOString().slice(0, 16).replace("T", " "); };
function statusOf(e) {
  if (/POSTPONED|ABANDONED|SUSPENDED|DELAYED/.test(e.status)) return "POSTPONED";
  if (/CANCEL/.test(e.status)) return "CANCELLED";
  if (e.completed || e.state === "post") return "FINISHED";
  return "SCHEDULED";
}

// ---- 本体 ----
const data = loadData(DATA, fs);
const now = Date.now();
const report = [];
let fatal = 0;

for (const lg of LEAGUES) {
  const mine = data.matches.filter(m => m.league === lg.id);
  if (!mine.length) { report.push(`${lg.id}: 既存データに試合なし → スキップ`); continue; }
  let events;
  try { events = await fetchLeague(lg); }
  catch (e) { report.push(`${lg.id}: 取得失敗（${e.message}）→ 既存データを維持`); fatal++; continue; }
  if (!events.length) { report.push(`${lg.id}: ESPNから0件 → 既存データを維持`); if (lg.id !== "J2") fatal++; continue; }

  // クラブ名の解決
  const jaSet = new Set(mine.flatMap(m => [m.home, m.away]));
  const index = lg.kind === "eu" ? buildIndex(Object.entries(JA).filter(([, ja]) => jaSet.has(ja)).map(([en]) => en)) : null;
  const nameMap = new Map(), unresolved = new Set();
  const resolve = en => {
    if (nameMap.has(en)) return nameMap.get(en);
    let ja = lg.kind === "eu" ? (JA[matchTeam(index, en)] || null) : jNameFromEn(en);
    if (ja && !jaSet.has(ja)) ja = null;
    if (!ja) unresolved.add(en);
    nameMap.set(en, ja);
    return ja;
  };
  // 同じ日本語名に複数のESPN名が対応していたら照合ミスの疑い
  const pairs = new Map(); // "home|away" → 候補イベント[]
  let outside = 0, skippedOnly = 0;
  for (const e of events) {
    const home = resolve(e.home), away = resolve(e.away);
    if (lg.only && home !== lg.only && away !== lg.only) { skippedOnly++; continue; }
    if (!home || !away) continue;
    const k = `${home}|${away}`;
    (pairs.get(k) ?? pairs.set(k, []).get(k)).push(e);
  }
  const rev = new Map();
  for (const [en, ja] of nameMap) if (ja) (rev.get(ja) ?? rev.set(ja, []).get(ja)).push(en);
  const dupNames = [...rev].filter(([, ens]) => ens.length > 1);

  let matched = 0, timeChanged = 0, newlyConfirmed = 0, setTbd = 0, fin = 0, postponed = 0, missing = 0, jConflicts = 0, jCandidates = 0;
  const changes = [], conflicts = [], candidates = [], missingList = [];
  const byKey = new Map(mine.map(m => [`${m.home}|${m.away}`, m]));
  for (const k of pairs.keys()) if (!byKey.has(k)) outside++;
  for (const m of mine) {
    const cand = pairs.get(`${m.home}|${m.away}`);
    if (!cand) { missing++; if (missingList.length < 12) missingList.push(`第${m.matchday}節 ${m.home} vs ${m.away}`); continue; }
    // 延期元と振替先が両方載っている場合は、延期・中止でない方 → 無ければ日付の新しい方
    const live = cand.filter(e => !/POSTPONED|CANCEL/.test(e.status));
    const e = (live.length ? live : cand).slice().sort((a, b) => b.utc.localeCompare(a.utc))[0];
    matched++;
    const st = statusOf(e);
    const wasTbd = !!m.tbd || !!m.dateTBD;
    let tbd = !e.timeValid;
    if (lg.kind === "j" && st === "SCHEDULED" && jstHour(e.utc) < 9) tbd = true;
    if (st === "FINISHED") tbd = false;

    if (lg.kind === "j" && !args["prefer-espn"] && st !== "FINISHED") {
      // Ｊリーグの未消化試合: 日時は書き換えず、差分だけ報告する
      if (!tbd && m.utc !== e.utc) {
        if (!wasTbd) { jConflicts++; conflicts.push(`第${m.matchday}節 ${m.home} vs ${m.away}: 既存 ${fmtJst(m.utc)} / ESPN ${fmtJst(e.utc)}`); }
        else { jCandidates++; candidates.push(`第${m.matchday}節 ${m.home} vs ${m.away}: ESPN ${fmtJst(e.utc)}（既存は ${fmtJst(m.utc).slice(0, 10)} 時刻未定）`); }
      }
    } else if (lg.kind === "j" && tbd) {
      // 終了済みなのに時刻が不正 → 日時は既存のまま
    } else {
      if (m.utc !== e.utc) {
        if (!wasTbd && !tbd && new Date(e.utc).getTime() > now) { timeChanged++; if (changes.length < 40) changes.push(`第${m.matchday}節 ${m.home} vs ${m.away}: ${fmtJst(m.utc)} → ${fmtJst(e.utc)}`); }
        m.utc = e.utc;
      }
      if (tbd) { if (!m.tbd) setTbd++; m.tbd = true; }
      else { if (wasTbd) newlyConfirmed++; delete m.tbd; }
      delete m.dateTBD;
    }
    if (st === "FINISHED") fin++;
    if (st === "POSTPONED") { postponed++; if (changes.length < 60) changes.push(`延期: 第${m.matchday}節 ${m.home} vs ${m.away}（${fmtJst(e.utc)} 予定だった）`); }
    m.status = st;
    delete m.score;
  }
  // 欧州: 一括仮時刻の検出（3週間以上先のみ）
  let bulk = 0;
  if (lg.kind === "eu") {
    const groups = new Map();
    for (const m of mine) { const k = `${m.matchday}|${m.utc}`; (groups.get(k) ?? groups.set(k, []).get(k)).push(m); }
    for (const g of groups.values()) {
      if (g.length < BULK_MIN) continue;
      if (new Date(g[0].utc).getTime() - now < BULK_HORIZON_MS) continue;
      for (const m of g) if (m.status === "SCHEDULED" && !m.tbd) { m.tbd = true; bulk++; }
    }
  }
  const total = mine.length, tbdNow = mine.filter(m => m.tbd).length;
  report.push(`${lg.id}: ESPN ${events.length}件 / 照合 ${matched}/${total} / ESPNに無い ${missing} / データ外カード ${outside}` +
    ` / 終了 ${fin} / 延期 ${postponed} / 新たに時刻確定 ${newlyConfirmed} / 確定時刻の変更 ${timeChanged} / 一括仮時刻→未定 ${bulk} / 時刻未定 計${tbdNow}` +
    (lg.kind === "j" ? ` / 公式値と食い違い(未反映) ${jConflicts} / 要公式確認(未反映) ${jCandidates}` : ""));
  if (unresolved.size) { report.push(`  !! 名寄せできないESPN名: ${[...unresolved].join(", ")}`); if (!lg.only) fatal++; }
  if (dupNames.length) { report.push(`  !! 1クラブに複数のESPN名: ${dupNames.map(([ja, ens]) => `${ja} ← ${ens.join(" / ")}`).join("; ")}`); fatal++; }
  if (missing) report.push(`  ESPNに無い試合(先頭): ${missingList.join(" | ")}`);
  if (missing > total * 0.05) fatal++;
  for (const c of changes) report.push(`  変更: ${c}`);
  for (const c of conflicts) report.push(`  食い違い: ${c}`);
  for (const c of candidates) report.push(`  要公式確認: ${c}`);
}

// 仕上げ: キックオフから2時間半経過した確定試合は終了扱い（ESPN未取得リーグの保険）
let timeFin = 0;
for (const m of data.matches) {
  if (!m.tbd && m.status === "SCHEDULED" && new Date(m.utc).getTime() + 150 * 60e3 < now) { m.status = "FINISHED"; timeFin++; }
}
report.push(`仕上げ: 経過時間による終了扱い ${timeFin}`);
report.push(`合計 ${data.matches.length}試合 / 終了 ${data.matches.filter(m => m.status === "FINISHED").length} / 延期 ${data.matches.filter(m => m.status === "POSTPONED").length} / 時刻未定 ${data.matches.filter(m => m.tbd).length}`);

console.log(report.join("\n"));
if (fatal && !args.force) {
  console.error(`\n✖ 照合に問題が ${fatal} 件あるため data/matches.js は変更していません（内容を確認し、問題なければ --force）。`);
  process.exit(2);
}
if (args.dry) { console.log("\n(--dry: 書き込みなし)"); process.exit(0); }
saveData(DATA, fs, data);
console.log(`\n✔ ${DATA} を更新`);
