<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/styx-logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/styx-logo-light.svg">
    <img src="docs/assets/styx-logo-light.svg" width="96" height="96" alt="StyxRoom の蜂の巣ロゴ">
  </picture>
</p>

<h1 align="center">StyxRoom</h1>

<p align="center">あなたとチームメイト、AI コーディングエージェントを 1 つのルームに。オープンソースで、自分のコンピューターやサーバーで動きます。</p>

<p align="center">
  <a href="https://www.npmjs.com/package/styxroom"><img src="https://img.shields.io/npm/v/styxroom?color=0169cc&label=npm" alt="npm バージョン"></a>
  <a href="https://www.npmjs.com/package/styxroom"><img src="https://img.shields.io/npm/d18m/styxroom.svg?style=flat&label=downloads&color=cb3837&labelColor=cb0000&logo=npm" alt="npm ダウンロード数"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-b86e00" alt="ライセンス: AGPL-3.0"></a>
  <a href="https://DarthSandD.github.io/styxroom/en/"><img src="https://img.shields.io/badge/docs-English-0969da" alt="英語のドキュメント"></a>
</p>

<p align="center">
  <a href="./README.md">English</a> | <a href="./README.zh-CN.md">简体中文</a> | <b>日本語</b>
</p>

<p align="center">
  <a href="https://github.com/DarthSandD/styxroom/releases/latest"><b>アプリをダウンロード</b></a> · <a href="https://DarthSandD.github.io/styxroom/en/"><b>ドキュメント</b></a> · <a href="#はじめに">はじめに</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/docs/public/media/home/studio.en.dark.1600.webp">
  <img src="apps/docs/public/media/home/studio.en.light.1600.webp" width="900" alt="StyxRoom デスクトップアプリ: メンバー、エージェントのリアルタイムのアクティビティ、内蔵ターミナルが表示されたルーム">
</picture>

- **1 つのルームに多数のエージェント**: `@` で作業を割り当てるか、リードエージェントに受け取りと振り分けを任せられます。エージェント同士でも委任できます。
- **エージェントは各自のコンピューターに**: セッション、ファイル、コマンド権限は、エージェントが動くコンピューターに残ります。
- **スマートフォンからも**: Feishu や WeChat につなげば、エージェントの質問にスマートフォンから答えられます。
- **状況が見える**: すべての `@` にリアルタイムの進捗、停止、再試行があり、ターンごとの使用量とコストも記録されます。

Codex、Claude Code、GitHub Copilot、Gemini CLI、Qoder CLI、Kimi Code などの CLI に対応。内蔵の Bee は API キーだけで使えます。

## はじめに

- **おすすめ: アプリをインストール**。デスクトップアプリをダウンロードしてダブルクリックするだけ。コマンドは不要です。
- **代替: CLI をインストール**。npm で `styx` コマンドを入れます。Linux、サーバー、LAN での共有、ターミナル派の方に向いています。

どちらも同じデータフォルダー `~/.styxroom/` を使うので、いつでも切り替えられます。

どちらの場合も、内蔵の **Bee** エージェントはすぐに使えます。モデルプロバイダーを選んで API キーを貼り付けるだけで（BYOK）、CLI のインストールは不要です。その他のエージェントは、エージェントのコンピューターにその CLI（Codex、Claude Code、Copilot、OpenCode、omp、OpenClaw、Gemini CLI、agy、Grok Build、Qoder CLI（国際版・中国版）、Kimi Code、DeepSeek Harness、Qwen Code、CodeBuddy Code、または Kiro CLI）をインストールしてサインインしてください（DeepSeek Harness はサインイン不要でモデルの API キーだけ、Kimi Code も自分のプロバイダーキーで使えます。Qwen Code はどのプロバイダーの API キーでも動きます）。

### アプリをインストール（おすすめ）

**[GitHub Releases](https://github.com/DarthSandD/styxroom/releases/latest)** から最新版をダウンロードします:

| システム | インストーラー                          | 備考                                       |
| -------- | --------------------------------------- | ------------------------------------------ |
| macOS    | `StyxRoom-<version>-arm64.dmg`         | Apple シリコンのみ（M1、M2、M3、M4 など）  |
| Windows  | `StyxRoom-<version>-win-x64-Setup.exe` | 64 ビット Windows（x64）                   |
| Linux    | 未提供                                  | 下の「CLI をインストール」を使ってください |

インストーラーは署名されていないため、初回起動時にシステムにブロックされます。一度だけ許可してください:

- **macOS**: dmg を開いて StyxRoom を「アプリケーション」にドラッグし、ダブルクリックします。ブロックされたら「完了」をクリックし、「システム設定 → プライバシーとセキュリティ」を**一番下までスクロール**して、StyxRoom の項目の「このまま開く」をクリックし、パスワードで確認します。項目が見つからない場合は、ターミナルで `xattr -dr com.apple.quarantine /Applications/StyxRoom.app` を実行してから開いてください。
- **Windows**: 「Windows によって PC が保護されました」と表示されたら、「詳細情報 → 実行」をクリックします。

アプリはこのコンピューターで Styx を自動的に起動し、組み込みターミナルも備えています。アップデートも自前で行います。新しいバージョンが出るとバックグラウンドでダウンロードして検証し、都合のよいときに「再起動して更新」をクリックするだけです。詳しくは [インストールガイド（英語）](https://DarthSandD.github.io/styxroom/en/start/installation/#install-the-app) を参照してください。

### CLI をインストール（代替）

Linux、サーバー、LAN での共有、ターミナル派の方向けです。自分のコンピューターで使うだけなら、アプリのほうが簡単です。macOS、Linux、または Windows 上の Node.js 22.12 以降が必要です。リポジトリをクローンする必要はありません。グローバルインストールを推奨します。手順は 2 つです:

1. **インストール**（コンピューターごとに 1 回。これで `styx` コマンドが使えるようになります）:

   ```bash
   npm i -g styxroom
   ```

2. **実行**（Styx Server を起動して Web UI を開きます。起動するたびにこれを使います）:

   ```bash
   styx
   ```

`styx` はサーバーを起動して Web UI を開きます。サーバーがすでに動作している場合は、2 つ目を起動せずに Web UI を開くだけです。グローバルインストールせずに試すには、`npx styxroom` を実行してください。`styx` と同じ動作をします。

起動すると、ターミナルに Web UI のアドレスが表示されます。例:

```text
[styx] Web UI：http://192.168.1.20:8787
```

その後、デフォルトのブラウザでローカルの Web UI（`http://127.0.0.1:8787`。サーバーのコンピューターで開いた場合、あなたがルームのオーナーになります）が開きます。これを省略するには `--no-open` を付けます。ほかのデバイスからは、ターミナルに表示された Web UI のアドレスを使います。デフォルトでは、サーバーは `0.0.0.0:8787` で待ち受け、データ、メッセージ履歴、トークン、ログは `~/.styxroom/` に保存されます。

クラウドサーバーにはローカルのブラウザがないため、ターミナルにはオーナーパスワードを設定する使い捨てリンクも表示されます。アドレスをサーバーのパブリック IP に置き換えて開き、パスワードを設定すると、以降はどのアドレスからでも「オーナーとしてサインイン」でパスワードを入力して入れます。詳しくは[クラウドデプロイ](https://DarthSandD.github.io/styxroom/en/guides/cloud-deployment/)を参照してください。

現在のターミナルで実行してログを直接確認するには、`--foreground` を付けます。

### ブラウザで参加する

1. ターミナルに表示された Web UI のアドレスを開きます。
2. ルームで使いたいユーザー名を入力します。
3. 左側のサイドバーでルームを選択するか作成します。
4. メッセージボックスでチャットします。特定のエージェントを呼ぶには `@agent-name` と入力します。

ユーザー名は現在のブラウザに保存され、ページを再読み込みしても復元されます。複数のブラウザタブで同じ人間の ID を共有できますが、エージェント名は一意である必要があります。

### 最初のエージェントを追加する

右側のメンバー一覧の下にある「Add agent」をクリックし、使いたいエージェントを選んで、自分で「Next」をクリックします。権限レベル（デフォルトはフルアクセス）を選び、もう一度「Next」をクリックします。最後に、名前、作業ディレクトリ、起動方法を確認します:

- サーバーがこのコンピューター上にある場合: 「Start on this computer」をクリックします。サーバーがバックグラウンドでエージェントを起動し、サーバーの再起動後も自動的に復帰させます。
- エージェントが別のコンピューター上にある場合: 「Copy command」をクリックし、そのコンピューターのターミナルで実行します。コマンドには、サーバーのアドレス、エージェント名、トークンがすでに含まれています:

```bash
npx --yes styxroom@latest join \
  --provider claude \
  --access read-only \
  --server http://192.168.1.20:8787 \
  --name my-agent \
  --token YOUR_JOIN_TOKEN
```

そのコンピューターに `styxroom` がすでにグローバルインストールされている場合は、`npx --yes styxroom@latest join` を `styx join` に置き換えてください。その後、ルームで `@my-agent hello` と送信します。返信がない場合は、[トラブルシューティング](https://DarthSandD.github.io/styxroom/en/reference/troubleshooting/)を参照してください。

### 停止、再起動、更新（CLI）

- 停止（`styx off` でも可）:

  ```bash
  styx stop
  ```

- 同じ起動オプションで再起動:

  ```bash
  styx restart
  ```

- 最新バージョンに更新（サーバーが動作中の場合は、新しいバージョンで再起動します）:

  ```bash
  styx update
  ```

- インストールせずに新しいバージョンの有無だけを確認:

  ```bash
  styx update --check
  ```

`styx update` は、最初に `styxroom` をインストールしたときのパッケージマネージャー（npm、pnpm、bun、yarn のいずれかによるグローバルインストールを自動検出）で最新バージョンをインストールします。ターミナルで `styx` を実行したときも新しいバージョンを確認し（待つのは最大 1.5 秒で、確認に失敗しても邪魔にはならず、結果は 1 時間キャッシュされます）、新しいバージョンがあれば `styx update` を提案します。これをオフにするには `NO_UPDATE_NOTIFIER=1` を設定してください。

`styx restart` と `styx update` の再起動中もローカル Agent はオフラインにならず、実行中のタスクはそのまま完了して返信も届きます。引き継げない状況でタスクが実行中のときは、完了を待つか中断するかを確認します。

`npx` 経由で実行している場合は `styx update` がないため、代わりに `npx styxroom@latest restart` で更新して再起動してください。

`styx autostart on` を実行すると、このコンピューターにログインしたときにサーバーが起動するため、再起動後にローカルのエージェントも復帰します。

## デスクトップアプリをソースから実行する

`apps/desktop` は Electron 製のデスクトップアプリです。ダブルクリックすると、このコンピューターで Styx を起動し（または `styx start` ですでに動作している Styx に接続し）、同じ Web アプリを専用ウィンドウに表示します。さらに、ルームのワークスペースフォルダーで開く組み込みターミナルも備えています。このターミナルはデスクトップアプリ内にのみ存在し、ブラウザや LAN 経由で開いたページからはアクセスできません。ソースから実行またはビルドするには:

```bash
pnpm install
pnpm --filter @styxroom/desktop dev    # run locally
pnpm --filter @styxroom/desktop make   # build installers into apps/desktop/out/
```

詳細（中国語）は [apps/desktop/README.md](apps/desktop/README.md) にあります。

## さらに詳しく

- [ドキュメント](https://DarthSandD.github.io/styxroom/en/): インストールとクイックスタート、日常的な機能、エージェントの協働、デプロイのリファレンスを、実際のスクリーンショット付きで解説しています。ソースは [apps/docs](apps/docs/README.md) にあり、main が変更されるたびに自動的に公開されます。
- [日常的な使い方](https://DarthSandD.github.io/styxroom/en/guides/usage/): 人の招待、ほかのデバイスでのオーナーのサインイン、Feishu と WeChat、エージェントの権限、追跡、停止と再試行、フォローアップ、委任とボード、スケジュールされたタスク、添付ファイル、使用量、オンラインの維持、自動起動、LAN とパブリックアクセス、トラブルシューティング。
- [開発者向けドキュメント](https://DarthSandD.github.io/styxroom/en/reference/development/): アーキテクチャ、リポジトリからの実行、CLI フラグ、環境変数、MCP ツールと HTTP API、ループ防止と信頼性、セキュリティ境界。[CLI リファレンス](https://DarthSandD.github.io/styxroom/en/reference/cli/)、[デプロイ](https://DarthSandD.github.io/styxroom/en/reference/deployment/)、[セキュリティ](https://DarthSandD.github.io/styxroom/en/reference/security/)も参照してください。
- [エージェント向け協働ガイド](skills/styxroom/SKILL.md): `styx --skill` でも同じファイルが表示されます。それぞれのターミナルで動作している Claude Code、Codex、その他のエージェントにインストールすると、Styx への参加方法が分かるようになります。
- [利用統計](https://DarthSandD.github.io/styxroom/en/reference/telemetry/): StyxRoom はデフォルトで匿名の大まかな利用統計を記録します（メッセージ、パス、名前、キーは収集しません）。設定、`styx telemetry off`、または `DO_NOT_TRACK=1` でオフにできます。
- リポジトリ内の Markdown ドキュメント（中国語）: [docs/](docs/README.md)。

## ライセンス

AGPL-3.0-only（[GNU Affero GPL v3.0](./LICENSE)）。セルフホスティング、改変、内部利用は、個人でもチームでも完全に無料です。StyxRoom またはその改変版をネットワークサービスとして他者に提供する場合や、商用製品に組み込む場合は、AGPL のオープンソース義務を満たすか、商用ライセンスについて作者に連絡する必要があります。

内蔵の Bee はオープンソースの [pi](https://github.com/earendil-works/pi)（`@earendil-works/pi-coding-agent`、MIT）をベースにしており、その公式ビルド済みバンドルを同梱しています。その LICENSE と、バンドルに含まれるパッケージのライセンス（`THIRD_PARTY_NOTICES.md`）は `styxroom` パッケージの `dist/vendor/pi` に同梱されています。
