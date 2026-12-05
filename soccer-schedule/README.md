# ６リーグ日程帳

Ｊ１・プレミアリーグ・ラ・リーガ・セリエＡ・ブンデスリーガ・リーグ・アンの日程を
**すべて日本時間（JST）** で一覧できる、ゼロ依存の単一HTMLアプリ。
Ｊ２は**北海道コンサドーレ札幌の試合のみ**特別収録（リーグ色はＪ１＝緑、Ｊ２＝深緑）。

## 使い方

`index.html` をブラウザで開くだけ（サーバー不要・オフライン動作）。

- **リーグチップ** … タップで絞り込み（複数選択可、「すべて」で解除）。数字は今後の試合数
- **今後 / 終了 / すべて** … 終了は新しい順に表示（**スコアは表示しない**）
- **日付 / 節** … 日付順（日本時間の日付で区切り）か、リーグ×節ごとのまとまりで表示
- **日付ストリップ** … 今日から14日分。タップでその日にジャンプ（数字はその日の試合数）
- **検索欄** … クラブ名・スタジアム名・リーグ名で絞り込み
- **★ 推し** … クラブ名をタップすると推しクラブに登録（端末に保存）。「★ 推し」チップで推しの試合だけに絞れる
- **ネタバレ防止**: 試合結果・スコアは画面にもデータにも一切含めない（終了した試合は「終了」とだけ表示）。キックオフ後2時間強は「キックオフ済」表示
- 深夜キックオフ（例: プレミアの日曜16:30 → 日本の月曜0:30）も日本のカレンダー上の日付に正しく振り分け
- 設定・推しクラブは端末に保存される（localStorage）

## データについて（2026-27シーズン・実データ収録済み）

`data/matches.js` には **2026-27シーズンの実際の日程 全2,170試合** を収録済み
（Ｊ１ 380・Ｊ２札幌 38・プレミア 380・ラリーガ 380・セリエＡ 380・ブンデス 306・リーグアン 306）。
2026-12-05 時点までの消化状況（終了／未消化）と確定キックオフ日時を反映。スコアは収録しない。

### 収録内容と精度

- **対戦カード・節・開催日の骨格**: 欧州5リーグは [openfootball](https://github.com/openfootball)、Ｊ１・Ｊ２は
  Ｊリーグ公式日程由来の [j-schedule-ics-maker](https://github.com/takahashimasaki4biz/j-schedule-ics-maker)
  （どちらも2026年10月中旬以降は更新が止まっているため、以後の更新は下記の方式で行う）
- **確定キックオフ日時**: プレミアは FPL 公式データ、その他は各リーグ公式発表・クラブ公式・報道の確報を
  `data/corrections/` に記録して反映（別系統のソースで独立に検証できた行には `verified: true` を付けている）
- **未確定の節は「時刻未定」表示**（日付は暫定。放送編成の発表で確定していく）
- Ｊリーグの2027年開催分（Ｊ１第21節〜、Ｊ２第23節〜）のキックオフ時刻は、公式が 2026-12-11 に発表予定

### データを最新化する（Node 18+、APIキー不要）

```bash
# A) まとめて更新（推奨）: ESPN の公開APIから全7大会の日時と消化状況を取り込む
#    ※ site.api.espn.com に届く環境が必要（Claude Code では環境「jockey_game」を選んで実行。自分のPCならそのまま動く）
node scripts/update-espn.mjs

# B) GitHub にしか届かない環境での代替
node scripts/update-pl-fpl.mjs        # プレミア: FPL公式データ(GitHubミラー)
node scripts/update-europe.mjs        # 欧州5リーグ: openfootball（上流が更新されている場合のみ有効）
node scripts/update-jleague-ics.mjs   # Ｊリーグ: 公式日程由来ICS（上流が空の間は何もしない）

# C) 補正ファイルの適用と仕上げ（終了判定）。公式発表で分かった日時は
#    data/corrections/YYYY-MM-DD-*.json に書いてから実行する（形式はスクリプト冒頭のコメント参照）。
#    適用済みのファイルは data/corrections/applied/ に移る
node scripts/apply-corrections.mjs
```

- どのスクリプトもスコアは書き込まない（ネタバレ防止）。終了判定はキックオフから2時間半経過で自動
- `update-espn.mjs` はＪリーグの日時を自動では書き換えない（公式発表が正。ESPNとの差分は報告だけする）
- `update.mjs`（football-data.org のAPIキーを使う旧方式）も残してある
- 公開サイトへは、`data/matches.js` を更新して `feat/aaa-phase1` にプッシュすると GitHub Pages に反映される

## ファイル構成

```
index.html                      表示アプリ本体（ゼロ依存）
data/matches.js                 日程データ（window.SCHEDULE_DATA を定義）
data/corrections/*.json         公式発表で確認した日時の記録（未適用分）
data/corrections/applied/       適用済みの補正（履歴）
scripts/update-espn.mjs         全7大会の更新（ESPN公開API・キー不要）
scripts/update-pl-fpl.mjs       プレミア更新（FPL公式データのGitHubミラー・キー不要）
scripts/update-europe.mjs       欧州5リーグ更新（openfootball・キー不要）
scripts/update-jleague-ics.mjs  Ｊリーグ日程更新（ICS方式・キー不要）
scripts/apply-corrections.mjs   補正適用＋終了判定の仕上げ
scripts/update.mjs              旧方式（football-data.org / Ｊリーグ公式サイトHTML解析）
scripts/lib/teams.mjs           クラブ名対訳・照合の共通モジュール
```

## データ形式

```js
window.SCHEDULE_DATA = {
  generatedAt: "ISO8601",   // 生成時刻（UTC）
  sample: true/false,       // サンプルデータかどうか（trueで警告バナー表示）
  leagues: [{ id, name, short, country, color }],
  matches: [{
    league: "J1|J2|PL|PD|SA|BL1|FL1",
    matchday: 2,             // 節
    utc: "ISO8601",          // キックオフ（UTC）。表示側で JST に変換
    home, away, venue,
    status: "SCHEDULED|FINISHED|IN_PLAY|POSTPONED|CANCELLED",
    tbd: true,               // キックオフ時刻未定なら（日付は暫定表示）
    dateTBD: true            // 開催日そのものが未定なら（例: J1第20節 京都×岡山）
  }]
};
```
