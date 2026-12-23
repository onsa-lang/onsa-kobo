+++
status = "DONE"
kind = "work"
depends = ["KD-3"]
+++
# KT-1 app の土台、入れ物の口、コンパイラの作り方

- 内容:
  - `app/` に、起動、型の検査、テストの命令を用意する。
  - ファイル、音の出口、MIDI の口を決め、ページの側の実装を一つ書く。本体はこの口だけを呼ぶ。
  - `compiler/` に、使う onsalang のコミットと、そこから `.wasm` と `onsa_web.js` を作る命令を置く。手元に onsalang があればそれを使える。作った物は git が無視する。
- 終わりの条件: 新しく clone した所から、書いてある手順だけでページが開き、コンパイラの版の字が出る。本体のテストが、偽の入れ物で動く。
- 結果: 2026-12-23。作りは [`design/app.md`](../design/app.md)、手順はルートの `README.md`。
  - 使うコミットは `compiler/onsalang.json` の一か所。`compiler/build.mjs` は手元の onsalang を読むだけで、そこの作業中の物には触らない（要るコミットを `compiler/onsalang/` に写して作る）。クラウドの Linux で一からのビルドは 3 分 31 秒。
  - 本体のテストは、偽の入れ物（`test/page.ts`、`test/node-audio.ts`）で、画面を開く所から音の値まで通る。
  - 新しく clone した所から、`README.md` の手順（GitHub から onsalang を取る形）でコンパイラを作り、テストまで通した（クラウドの Linux）。
  - 本物の Chrome で開き、版の字が出た（[記録](../notes/2026-12-23-stage1-chrome.md)）。
