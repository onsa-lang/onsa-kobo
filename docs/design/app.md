# app の作り

段 5 の途中までの作り。行ごとの値と波形は [`probes.md`](probes.md)、再生の位置は [`time.md`](time.md)。決めた理由は [KD-3](../decisions/KD-3.md)〜[KD-5](../decisions/KD-5.md)。

## 分け方

矢印は「知っている」の向き。画面を作り替えても、下の部品は変わらない。

```
ui ──> window ──> audio ───> host（型だけ）
        ├───────> project ─> host（型だけ）
        └───────> wiring ──> compiler
main ──> 全部と host/browser
```

| 場所 | 持つ物 |
|---|---|
| `src/host/host.ts` | 入れ物の口（KD-9）。ファイル、音の出口、MIDI の型だけ |
| `src/host/browser.ts` | 口の、ページの側。フォルダ、AudioContext、Web MIDI に触るのはここだけ |
| `src/project/` | ソースの字の正本。画面、コンパイラ、フォルダは皆ここを読み書きする |
| `src/project/layout.ts` | ウィンドウの場所と、そのファイル（KD-18）。ほかと同じプロジェクトのファイルなので、保存と、両方で変わった時の扱いは同じ仕組み。コンパイラには渡さない |
| `src/project/knob-file.ts` | flow のつまみの位置と、そのファイル（KD-6）。扱いは配置のファイルと同じ |
| `src/compiler/` | Worker の中のコンパイラと、検査の時機 |
| `src/audio/table.ts` | `.wasm` の表。つまみは入力ごとでなく、平らな並びで返す |
| `src/audio/runner.ts` | flow の実体一つを C の約束（onsalang の仕様 §14.2・§14.4）で呼ぶ。ブラウザの物を使わない |
| `src/audio/worklet.ts`、`voice.ts` | 鳴っている実体一つの、音のスレッドの側とページの側。次の版への差し替えも。二つの間の知らせは全て名前（つまみの ID、入力の名前）で書くので、どの版が鳴っていても通じる。行の値を読む `read` だけは場所で書くので、版ごとに頼み直す |
| `src/audio/clock.ts` | 一つだけの時計。塊を、くり返しの端と小節の頭で切る。flow もブラウザも知らない（[`time.md`](time.md)） |
| `src/audio/steady.ts` | 鍵を、弾いた時から同じだけ後に鳴らすための計算と、ページと音の二つの時計を合わせる所。ブラウザを知らない |
| `src/audio/way.ts` | 出てから入るまでの長さを、短い音で測る。ブラウザを知らない |
| `src/window/sound-desk.ts` | 音の機器。何を選んだか、抜けた時にどうするか。ページに一つ。画面を知らない |
| `src/window/midi-desk.ts` | MIDI の機器と、鍵の送り先。どこで押したかを覚え、そこで離す。ページに一つ。画面を知らない |
| `src/ui/devices-view.ts` | 上の帯の、入力の入り切りと「機器」の札 |
| `src/window/transport.ts` | 再生、停止、頭へ、テンポ、拍子、くり返し。ページに一つ。画面を知らない |
| `src/project/song-file.ts` | 曲のファイル（KD-6）。扱いは配置のファイルと同じ |
| `src/audio/notes.ts` | 手で置いたノートを、一サンプルの正しさでイベントにする。押したままの鍵を覚える。flow もブラウザも知らない |
| `src/audio/lines.ts` | つまみの線。曲のある位置で、つまみがどこにあるか。flow もブラウザも知らない |
| `src/audio/version.ts` | flow の版一つを、曲の時間に沿って進める。つまみ、線、イベント、拍を、それぞれのサンプルで渡す。音のスレッドと、先を見る所の両方が使う |
| `src/audio/ahead.ts` | イベントを出す flow を、音を出さずに先へ走らせ、ノートを読む |
| `src/wiring/turn.ts` | イベントを出す箱を入力に、入力のノートをコードに替える。書き出すファイルの形もここ |
| `src/window/foresight.ts` | 先の並びをいつ計算し直すか、写す時の確かめと書き込み。画面を知らない |
| `src/project/line-edit.ts` | 線の点を動かした後の並び。同じ拍に来た点は、そこで飛ぶ形にする |
| `src/project/note-edit.ts` | ノートを動かす、伸ばす、重ならないようにする。どれも新しい並びを返す |
| `src/window/composer.ts` | flow 一つのノートとつまみの線。取り消しの列、保存と音への知らせ。画面を知らない |
| `src/ui/timeline-face.ts` | ウィンドウの「並び」の面。升目、鍵、小節の帯、手の操作 |
| `src/ui/line-view.ts` | その中で、つまみの線を一本描き、点を動かす所 |
| `src/ui/transport-view.ts` | 上の帯の、時間の操作 |
| `src/audio/state.ts` | onsalang の `moveState`。音のスレッドで動く、ただ一つの onsalang の JavaScript |
| `src/window/live.ts` | 打った字から音まで。いつ検査し、いつ、どの順に、どのコードから音を作り直すか。flow ごとの実体と、つまみのファイルを持つ。画面を知らない |
| `src/window/flow-window.ts` | ウィンドウ一つ分の、音、つまみの値、入れる音。画面を持たない |
| `src/window/steps.ts` | Ctrl+W の次のキーの意味と、どのウィンドウがその側にあるか（KT-34）。画面を知らない |
| `src/audio/watching.ts` | 音のスレッドで、状態の中の値を一サンプルごとに読む |
| `src/audio/scope.ts` | 見るための音。最近のサンプルを覚え、止まって見える波形と、大きさを計算する。画面を知らない |
| `src/audio/spectrogram.ts` | その音から、高さごとの強さを一列ずつ計算する（KT-52）。見た時だけ、ページの側で働く。画面を知らない |
| `src/ui/` | 画面。編集の部品は `editor.ts` の型だけで扱う。CodeMirror を知るのは `code-*.ts` のうち `code-pane.ts` のほかだけ |
| `src/wiring/diagram.ts` | 図の箱と線を、コンパイラの答え（`FlowShape`）から作る。線の付く所の計算。画面を知らない |
| `src/wiring/arrange.ts`、`route.ts` | 箱の並べ方と、線の通り道。並べ方は、音の進む列に分け、線の交差が減る順にし、線が水平に近づく高さに置く。線は、ほかの箱の下を通りそうなら上か下をよける |
| `src/wiring/edit.ts` | 図の操作一つを、ファイルの新しい字にする。要る所だけを変え、できない時は理由を返す |
| `src/wiring/knobs.ts` | 部品のつまみ。鳴らすために作る写しで、部品に渡す数を `@param` の入力に置き換える。画面を知らない |
| `src/wiring/kinds.ts` | 型の宣言（struct、配列、enum）と、コードに書かれたその値を、字のまま読み書きする。つまみ一つまでの道は `eq.0.freq` の形。画面を知らない |
| `src/wiring/defaults.ts` | つまみの今の値を、コードの `default` にする（KD-6）。まとまったつまみは、入力の `@param` に全体を書く |
| `src/window/board.ts` | まとまったつまみの並べ方。同じ組は一つの枠、同じ配列は一列。画面を知らない |
| `src/ui/knob-board.ts` | その枠と列。GUI の面と、開いた箱が使う |
| `src/ui/box-face.ts` | 開いた箱の GUI の面。値は `FlowWindow` にあり、手を放した時に数をコードへ渡す |
| `src/ui/diagram-view.ts` | 箱と線を描き、手の動きを `Step` にして渡す。コードは変えない |
| `src/ui/surface.ts`、`grid.ts` | ウィンドウの面。格子に並べるか、好きな場所に置く。どれが手前か、動かす手。ウィンドウの中身を知らない。`grid.ts` は格子の割合の計算だけ |
| `src/project/joint.ts` | いくつものファイルにまたがる一つの変更。一つのファイルの取り消しに、ほかのファイルを付いて行かせる |
| `src/wiring/family.ts` | どの flow がどれを中に持つか。コンパイラの答えから毎回読む |
| `src/ui/wiring-face.ts` | ウィンドウの図の面。箱の道具、見える大きさ、手の動きをコードに書く所。ページに頼む物は `Site` にまとめた |
| `src/ui/window-view.ts` | 画面の上のウィンドウ一つ。flow の物（コード、図、ミキサー、GUI の面）と、ファイルの物 |
| `src/compiler/shapes.ts` | コンパイラの `flows` の答えを、図の使う形（`FlowShape`、`let` ごとに箱一つ）に直す。答えの形を知るのは、ここと `protocol.ts` だけ |
| `src/wiring/numbers.ts` | コードのどの数を、どの範囲で回せるか。鳴らすための写しに入れるのは `knobs.ts` の `passHeld`、握ってから放すまでは `live.ts` の `number` |
| `src/wiring/probes.ts` | 残した版の表から、部品の場所と、名前の付いた値の場所を引く |
| `src/window/sight.ts` | 一つのエディタの行ごとに、どの値を見せるか。同じ flow がいくつも鳴っている時に、どれを見るか。画面を知らない |
| `src/ui/line-scopes.ts` | それを行の後ろに描く。見えている行だけを、音のスレッドに読ませる |
| `src/wiring/speeds.ts` | 行ごとの速さ（クロック）。画面を知らない |
| `src/ui/code-number.ts` | 編集画面の側。数の上に浮くつまみ |
| `src/wiring/groups.ts` | 箱の組。線から作る初めの組、手で変えた組との合わせ方、畳んだ図。画面を知らない |
| `src/wiring/gather.ts` | 箱を一つの flow にまとめる、元にばらす。新しいコードを返すだけで、書くのは図の面。画面を知らない |
| `src/window/grouping.ts` | flow 一つの組と、手の操作。`onsa-kobo.json` の `groups` に書く。画面を知らない |
| `src/wiring/tables.ts` | コードの表（`const` の数の並び）を字から読み、升の字だけを書き換える。どの flow がどの表を読むか |
| `src/window/table-desk.ts` | その表に手がした事を、コードと音へ渡す。取り消しの列。画面を知らない |
| `src/wiring/craft.ts` | 「＋」と「直す」で書くコード（入力、升目、音源、列、`on`、単位）。どの部品が使えるかもここ |
| `src/wiring/outlet.ts` | flow の出力の式の、音を足せる所 |
| `src/wiring/starters.ts` | プロジェクトに部品が無い時に Kobo が書く、短い部品 |
| `src/wiring/near.ts`・`src/wiring/links.ts` | 面に出ない理由と直し方。コードのどの行が、どの面のどこに出ているか |
| `src/window/workshop.ts`・`src/window/pen.ts` | それを頼む所と、検査した字から作り、試し、一度に書く手順。画面を知らない |
| `src/window/turns.ts` | 別々の所にある取り消しの列を、した順に戻す |
| `src/ui/code-links.ts` | コードの行の後ろの印 |
| `src/wiring/copies.ts` | 大きな値を写す行と、その言葉（KT-53）。画面を知らない |
| `src/ui/copy-marks.ts` | それを行の後ろに描く。どのウィンドウの flow の分かは、字が同じ時だけ付け直す |
| `src/ui/table-view.ts` | 表の升目 |
| `src/wiring/mixer.ts` | ミキサーの列をコードから決める。S の時に、どのつまみを切るか。画面を知らない |
| `src/ui/mixer-face.ts` | ウィンドウのミキサーの面。値とコードへの書き込みは、箱の中のつまみと同じ所を通る |
| `src/ui/scope-view.ts` | 波形と大きさの棒。画面の一コマごとに描き、鳴っていない時は休む |
| `src/ui/spectrogram-view.ts` | スペクトログラム。強さに色を付け、指した所を読む。止めた後も絵を残す |
| `src/wiring/screen.ts`、`src/window/screen.ts`、`src/ui/screen-view.ts` | flow で書いた画面（試し）。見つける、動かす、描く（[`screen.md`](screen.md)） |
| `src/compiler/names.ts`、`complete.ts` | 補完。宣言の頭だけを読んだ名前と、カーソルの所に書ける物。画面を知らない |
| `src/compiler/look.ts` | 名前の型とクロック、定義の場所。LSP のメッセージを作って読むのは、ここだけ。std のファイルの経路は `onsa:///` で始まる |
| `src/window/trail.ts` | 定義へ飛ぶ前にいた所の並び |
| `src/ui/code-look.ts` | 編集画面の側。触れた時の表示と、飛ぶキー |
| `src/compiler/export.ts` | flow 一つを書き出すための要求。`onsa.toml` から、書き出せる形を並べる |
| `src/trial/` | 機器の見え方を見る、別のページ（`/devices`、[KT-47](../tasks/KT-47.md)）。アプリの物は `ui/dom.ts` と `audio/way.ts` だけを使う |
| `src/project/fixes.ts` | 修正候補を当てる。検査した時の字と違えば、何もしない |

## 画面を後で替えるための境目

画面は当面 TypeScript で書き、後で flow の GUI から段階的に Onsa へ替えられるようにしておく（[KD-23](../decisions/KD-23.md)）。新しく書く物は次に従う。

- 状態と操作は `ui/` の外に置く。`ui/` は、状態を映し、手の動きを操作の呼び出しに変えるだけにする。
- `ui/` の外は、DOM、CodeMirror、`ui/` のファイルを知らない。`test/layers.test.ts` が確かめる。
- 境目を渡る値は、数、字、並び、欄だけの物にする。

### `ui/` に残っている、画面以外の判断

2026-12-24 に読んで数えた物。検査と音の手順（`app.ts` の `#checked`・`#rebuild` など）と、つまみの値の持ち主は、`window/live.ts` に出した（KT-25）。まとめて直さず、その所を触る時に外へ出す。

| 所 | 残っている判断 | 触る見込み |
|---|---|---|
| `app.ts` の `open`・`save`・`refresh`・`#renameFile`・`#newFlow`・`export` | プロジェクトを開く、保存する、名前を変える、書き出す手順。`confirm` と `prompt` の問いが中に混ざる | その操作を直す時 |
| `app.ts` の `#windows`・`#grid`・`#keepPlaces`・`#arrange`・`#left` | どのウィンドウが開いていて、どこにあり、何をファイルに残すか | 配置を直す時（KD-18） |
| `app.ts` の `fix`・`#mended`、`code-pane.ts` の `atCursor`・`format` | 修正候補の選び方と取り消し、整形 | その操作を直す時 |
| `app.ts` の `#define`・`#back` | 定義へ飛び、戻る手順。どのウィンドウで見せるか | その操作を直す時 |
| `app.ts` の `#children`・`#hues`・`#drawFamily` | flow の親子と色 | 親子の見せ方を直す時 |
| `wiring-face.ts` の `#step` | 検査を待ち、図の操作をコードに当て、ほかのファイルを付いて行かせ、鳴らす手順 | 図の操作を直す時 |
| `wiring-face.ts` の `#portsOf`・`#rangeOf`・`#drawChoice` | 箱のつまみの一覧、入力の範囲、足せる flow の選び方 | 箱の GUI の面を替える時 |
| `wiring-face.ts` の `draw`・`#seen`・`#kept` | 箱の場所を、コードの変化に付いて行かせる | 図を直す時 |
| `keyboard.ts` の `noteOn`・`noteOff`・`held` | MIDI の値の作り方と、どの鍵が押されているか | flow の GUI を替える時 |
| `knob.ts` の `toPlace`・`fromPlace`・`show` | つまみの角度と値の換算、数の見せ方 | flow の GUI を替える時 |
| `grid.ts`・`free-place.ts` | 画面を知らない計算だけのファイル。置き場が `ui/` なだけ | 移すだけでよい |

`window/flow-window.ts`、`wiring/`、`project/`、`compiler/`、`audio/` は、今も画面を知らない。

### flow の GUI の面を差し替える時に効く点

境目は `gui-face.ts` の `guiFace(window, hands)` と、それが返す `GuiFace`（`element`・`update`・`key`・`release`）。受け取る値は `FlowWindow` の `table`（`FlowTable`）、`knobs`、`value`、`signal`、`sounding`、呼ぶ操作は `turn`、`send`、`choose` で、これらは画面を知らない。次は画面の側に依っている。

- `GuiFace.element` は `HTMLElement`。`window-view.ts` がそのまま面に置く。Onsa の画面が何を描くにしても、置く場所として要素を一つ渡す形に変えることになる。
- `GuiFace.key` は `KeyboardEvent` を受け、`app.ts` の `key` が、カーソルが欄に無い時だけ渡す。渡すのを鍵の場所（`code`）と、押したか離したかだけにすれば、画面に依らない。
- `KnobHands`（手を放した、`default` にする）の型は `ui/flow-knob.ts` にある。中身は `FlowWindow` と `Knob` だけなので、`window/` に移せる。
- flow で書いた画面（KT-50）は、`guiFace` の中の一番上に出る。境目そのものは、まだ替えていない。
- 値は、`FlowWindow.listen` の知らせの後に `update` が読み直す形で、変わった物は渡らない。毎コマ描く画面なら、この形で足りる。
- つまみの部品（`flow-knob.ts`、`knob.ts`）は、図の箱の中の面（`box-face.ts`）と共用している。GUI の面だけを替えると、二通りのつまみが並ぶ。

## 気を付けること

- **音のスレッドには `TextDecoder` が無い。** 表はページの側で読んで渡し、panic の文はバイトのまま返す。
- **Worker と音のスレッドには import map が効かない。** そこで動く物は、相対の経路だけで読む。
- **音のスレッドで新しい実体を作る前に、ページで一度動かす。** ブラウザは関数を初めて呼んだ時に翻訳する。それを音のスレッドでさせない（`voice.ts` の `warm`）。
- **GUI の面は、中身の変わった組だけを作り直す。** 直した時に、手の中のつまみと鍵が離れないようにする。
- **鳴っている実体は、ウィンドウの外の物を見ない。** だから何枚でも同時に鳴る。
- **図は、いつも検査した字から作り直す。** 図の側に正本は無く、残すのは箱の場所だけ。箱の要素は使い回すので、開いた箱の編集画面は検査をまたいで残る。
- **鳴らす物は、コードと同じ字ではない。** 部品に渡す数は、写しの中では入力になっている（`withKnobs`）。数だけが変わった時は写しが同じになるので、作り直さずに値だけを渡す。写しは行を増やさないので、panic の行はコードの行と同じ。部品のつまみの ID は `.` で始め、flow の自分の ID と重ならない。写しの中の ID は番号（`.0`）で、作った後に箱の名前の ID に直す。ID は `.wasm` のコードにも入るので、箱の名前を使うと、名前を変えただけで別の版になる。
- **図の操作は、検査した字にだけ当てる。** 場所はコンパイラの答えなので、字が変わっていたら検査を待ってから当てる。取り消しのために、その flow のウィンドウの編集画面を通して書く。図は、いつもその flow のウィンドウの中にある。
- **線の端は、測らずに計算する。** 箱の頭と行の高さは `diagram.ts` の `BOX` と `style.css` の両方にあるので、一緒に変える（`?check` が本物の画面で比べる）。
- **図の場所は、いつも等倍の数で持つ。** 見える大きさは `transform` だけで変えるので、手の動きは `DiagramView` の `scale` で割る。
- **一つの見た目の名前を、二つの所で使わない。** `.box.input` に GUI の面の `.input` が掛かり、入力の箱だけ線からずれた（2026-12-23）。ミキサーの `.level` も、上下のウィンドウの間の線に掛かった（2026-12-24）。`test/style.test.ts` が、親を付けない決まりの名前を二つの部品が使うと落ちる。
- **手前は `z-index` で決め、要素は動かさない。** 要素を並べ替えると、編集画面がキーとスクロールの位置を失う。
- **握っている数は、一つだけ。** 回した数は、放した後も写しの中で入力のまま残る。写しが同じ字なので、放しても作り直さない。ほかの所が書き換わったら忘れ、次に作る時にコードのままの形へ戻る（音はビットまで同じ）。
- **コードに重ねる物は、字の間に入れない。** 浮かせる（つまみ）、空きに描く（色）、最後の字の後ろに置く（波形）のどれかにする。見る人が切れるようにする（KD-24）。
- **日本語の変換の間は、重ねる物を変えない。** 変換が途切れるので、`code-editor.ts` の `draw` を通して、終わるまで待つ。
- **音のスレッドからの知らせは、見ている時だけ。** 切れば `watch` で止まる。
- **機器の音は、flow に渡す所までしかつながない。** 入力から出口へ直接行く道は無い。入力を開くのは、いつも手（ハウリングするため）。
- **コンパイラは一つずつしか答えない。** 何枚分もの試聴を一度に頼むと、次の検査がその後になる。一つ終わるごとに、字が変わっていないかを見てから次を頼む（`Live` の `#rebuild`）。

- **補完は、型を知らない。** `x.` の後は、`x` の型が書いてある所（入力、引数、型を書いた `let`、`self`）だけで候補を出す。誤りのある書きかけのコードで働くことを優先し、コンパイラには尋ねない。onsalang に口ができたら置き換える（[`onsalang.md`](onsalang.md)）。
- **修正候補は、検査した時の字に当てる。** 名前の直しはファイルをまたぐので、一つでもファイルが変わっていたら当てず、検査し直す。複数のファイルを変えた時は、編集画面の取り消しでは一つしか戻らないので、上の知らせに「全て元に戻す」を出す。

## テスト

`npm test` は、本物のコンパイラと、別のスレッドの中の本物の処理器で、画面の操作から音の値までを通す。ブラウザは要らない。コンパイラは後から答えるので、テストでは別のスレッドに置き、答えまで待つ（`test/compiler.ts`）。

音と MIDI の機器は、偽の物（`test/node-audio.ts`・`test/node-midi.ts`）で確かめる。Chrome だけが持つ物（Worker、AudioWorklet、時計、ブラウザの中のフォルダ）は、`http://localhost:5170/?check` を Chrome で開いて確かめる（`src/check.ts`）。見た目、手触り、手元のフォルダを選ぶ窓は、人が見る。
