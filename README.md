# 車両運行記録簿（unkou-portal）

ChatGPT製「車両運行記録簿」（公開版19）を、**GitHub Pages ＋ Microsoftサインイン ＋ OneDrive 同期**で再構築したもの。
画面・計算・Excel保存は現行と同じ。変えたのは「ログインと保存先」だけです。

```
PC / iPhone の通常ブラウザ
   │  https://mt-hcg.github.io/unkou-portal/   （画面のコードだけを公開。走行データは入れない）
   │  Microsoftアカウントでサインイン（MSAL）
   ▼
本人のOneDrive  運行記録簿アプリ/records.json   （本人以外には見えない）
```

## 現行との違い
| 項目 | 現行 | 新 |
|---|---|---|
| 計算（差分調整ON/OFF・月間集計・ガソリン代・燃費） | app.js 内 | `public/calc.js`（関数本体は同一。`tests/equivalence.test.mjs` で現行と3000パターン一致を確認） |
| 画面（HTML/CSS） | 現行 | 同じ。追加は「サインイン」ボタンと設定画面の「データ」欄のみ |
| 保存先 | Cloudflare D1 | 本人のOneDrive上のJSON1ファイル |
| 認証 | ChatGPT Sites 専用 | Microsoftアカウント（Entra ID） |
| 同時編集 | 項目ごとに後勝ち（時刻なし） | **項目ごとの更新時刻**で新しい方を採用＋保存時にOneDriveのETagで競合検知して自動再試行 |
| バックアップ | なし | 設定画面で JSON を書き出し／取り込み |
| Excel | 游ゴシック・青見出し | **Meiryo UI・薄グレー見出し**（内容・列は同じ。調整内訳は計算結果から生成） |
| 帰着距離の列 | あり | **あり（現行どおり）** |
| 端末保存キー | `vehicle-mileage-log-v1` | `unkou-portal:*`（github.io は炎上・懲戒と同じドメインなので衝突防止） |

## 1. Entra でアプリ登録（Chokai-Viewer と同じ要領）
1. Entra管理センター →「アプリの登録」→「新規登録」
2. 名前：`Unkou-Viewer`（任意）／サポートされるアカウントの種類：**この組織ディレクトリのみ（シングルテナント）**
3. リダイレクトURI：種類 **シングルページアプリケーション（SPA）**、値 `https://mt-hcg.github.io/unkou-portal/`（末尾の `/` まで一致させる）
4. 登録後、「アプリケーション(クライアント)ID」と「ディレクトリ(テナント)ID」を控える（秘密情報ではない。クライアントシークレットは**作らない**）
5. 「APIのアクセス許可」→ Microsoft Graph →「委任されたアクセス許可」→ `Files.ReadWrite`、`User.Read`（管理者の同意が必要な場合は同意を付与）
6. （手元PCで試す場合のみ）SPAのリダイレクトURIに `http://127.0.0.1:4174/` も追加

## 2. GitHub に公開
1. リポジトリ `MT-HCG/unkou-portal`（Public）を作成
2. このフォルダの中身を画面からアップロード（`.github/workflows/pages.yml` も忘れずに。隠しフォルダが選べない場合は「Create new file」でパスに `.github/workflows/pages.yml` と入力して内容を貼り付け）
3. `public/config.js` を編集して `clientId` と `tenant`（ディレクトリ(テナント)ID）を入れる
4. Settings → Pages → Source を **GitHub Actions** にする
5. Actions が緑になったら `https://mt-hcg.github.io/unkou-portal/` を開く

## 3. 動作確認（受入）
- [ ] PCで開き「サインイン」→ Microsoftログイン → 「クラウドに保存済み」
- [ ] OneDriveに `運行記録簿アプリ/records.json` ができる
- [ ] iPhoneで同じアカウントでサインイン → PCの入力が見える
- [ ] iPhoneで入力 → PCでタブに戻る／15秒以内に反映される
- [ ] 機内モードで入力 → 復帰後に自動保存される
- [ ] 差分調整ON/OFF、Excel保存、設定の再読込後の保持
- [ ] 設定 →「バックアップを書き出す」でJSONが保存できる

## 4. 現行データの移行（承認後に実施）
現行アプリを開ける端末（iPhone等）で、次のどちらかで現行データのJSONを取り出し、新アプリの設定 →「バックアップを取り込む」で読み込む。
- **PC**：現行アプリを開き、F12 →「Console」に下記を貼り付け（`javascript:` は付けない）
- **iPhone**：下記をSafariのブックマークのURLとして保存し、現行アプリを開いてからそのブックマークを実行

```
javascript:fetch('/api/records',{credentials:'same-origin'}).then(r=>r.text()).then(t=>{var a=document.createElement('a');a.href=URL.createObjectURL(new Blob([t],{type:'application/json'}));a.download='old-records.json';document.body.appendChild(a);a.click()})
```
取り込みは同じ項目を上書きします。取り込み前に新アプリ側のバックアップを書き出してください。

## 5. 運用上の注意
- 復元：OneDrive上のファイルの「バージョン履歴」から戻せる。念のため定期的にJSONバックアップも書き出す
- Microsoftのログインは約1日で再サインインが必要になることがある（入力は端末に残り、再ログイン後に自動送信）
- 競合の判定は端末の時計を使う。端末の日時を手動で大きくずらさない
- 公開リポジトリに走行データやバックアップJSONを置かない。備考に顧客の個人情報は入力しない
- iOS 15.4 以上（現行と同じ機能を使用）

## 6. 開発・テスト
```
npm test     # 計算・現行との一致・同期・Excel（Excelの検証に python3 + openpyxl が必要）
npm start    # http://127.0.0.1:4174/ で動作確認（clientId 未設定ならこの端末のみ保存）
```
- `tests/fixtures/original-app.js` は現行（公開版19）の app.js。計算の一致確認用なので変更しない
- 仕様の正は引き継ぎ書。特に `public/calc.js` の計算は変更しない
