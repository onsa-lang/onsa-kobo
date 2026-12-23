# app の作り

段 1 の作り。決めた理由は [KD-3](../decisions/KD-3.md)〜[KD-5](../decisions/KD-5.md)。

## 分け方

矢印は「知っている」の向き。画面を作り替えても、下の部品は変わらない。

```
ui ──> window ──> audio ──> host（型だけ）
 └───> project ─────────────> host（型だけ）
 └───> compiler
main ──> 全部と host/browser
```

| 場所 | 持つ物 |
|---|---|
| `src/host/host.ts` | 入れ物の口（KD-9）。ファイル、音の出口、MIDI の型だけ |
| `src/host/browser.ts` | 口の、ページの側。フォルダ、AudioContext、Web MIDI に触るのはここだけ |
| `src/project/` | ソースの字の正本。画面、コンパイラ、フォルダは皆ここを読み書きする |
| `src/compiler/` | Worker の中のコンパイラと、検査の時機 |
| `src/audio/table.ts` | `.wasm` の表。つまみは入力ごとでなく、平らな並びで返す |
| `src/audio/runner.ts` | flow の実体一つを C の約束（onsalang の仕様 §14.2・§14.4）で呼ぶ。ブラウザの物を使わない |
| `src/audio/worklet.ts`、`voice.ts` | 鳴っている実体一つの、音のスレッドの側とページの側 |
| `src/window/flow-window.ts` | ウィンドウ一つ分の、音、つまみの値、入れる音。画面を持たない |
| `src/ui/` | 画面。編集の部品は `editor.ts` の型だけで扱う。CodeMirror を知るのは `code-editor.ts`・`code-popup.ts`・`code-vim.ts` だけ |
| `src/compiler/names.ts`、`complete.ts` | 補完。宣言の頭だけを読んだ名前と、カーソルの所に書ける物。画面を知らない |
| `src/project/fixes.ts` | 修正候補を当てる。検査した時の字と違えば、何もしない |

## 気を付けること

- **音のスレッドには `TextDecoder` が無い。** 表はページの側で読んで渡し、panic の文はバイトのまま返す。
- **Worker と音のスレッドには import map が効かない。** そこで動く物は、相対の経路だけで読む。
- **鳴っている実体は、ウィンドウの外の物を見ない。** 複数のウィンドウを同時に鳴らす段 2 でも、この形のまま増やせる。

- **補完は、型を知らない。** `x.` の後は、`x` の型が書いてある所（入力、引数、型を書いた `let`、`self`）だけで候補を出す。誤りのある書きかけのコードで働くことを優先し、コンパイラには尋ねない。onsalang に口ができたら置き換える（[`onsalang.md`](onsalang.md)）。
- **修正候補は、検査した時の字に当てる。** 名前の直しはファイルをまたぐので、一つでもファイルが変わっていたら当てず、検査し直す。複数のファイルを変えた時は、編集画面の取り消しでは一つしか戻らないので、上の知らせに「全て元に戻す」を出す。

## テスト

`npm test` は、本物のコンパイラと、別のスレッドの中の本物の処理器で、画面の操作から音の値までを通す。ブラウザは要らない。

Chrome だけが持つ物（Worker、AudioWorklet、時計、ブラウザの中のフォルダ）は、`http://localhost:5170/?check` を Chrome で開いて確かめる（`src/check.ts`）。見た目、手触り、手元のフォルダを選ぶ窓は、人が見る。
