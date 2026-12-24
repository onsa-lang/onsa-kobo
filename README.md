# Onsa Kobo

音声信号処理の言語 [Onsa](https://github.com/centrevillage/onsalang) の IDE。flow を書き、鳴らし、つまみを回しながら直す。

単体で動く版を主に作る。VS Code では簡易な版を使えるようにする。

段 1（書いて鳴らす）が動き、段 2（つなぐ）を作っている。flow のウィンドウを何枚も並べて同時に鳴らせ、flow のつながりを図で見て、図の上でつなぎ直し、全体を C か WASM に書き出せる。

## 動かす

要る物: Chrome、Node 22.18 以上、git、rustup（コンパイラを作るため）。

```
cd app
npm ci --ignore-scripts
npm run compiler
npm start
```

`http://localhost:5170/` を Chrome で開く。

- `npm run compiler` は、決めたコミットの onsalang からコンパイラを作る。初めは数分かかる。隣の `../onsalang` に手元の clone があれば、そこからコミットを読む（読むだけで、変えない）。別の場所なら `npm run compiler -- <場所>`。
- 新しい版にする時は、`git pull` の後に `npm ci --ignore-scripts`。`compiler/onsalang.json` が変わっていれば `npm run compiler` も。
- コードの面のキー: 候補は Enter か Tab で入れ、Ctrl+P で呼ぶ（開いている間は Ctrl+N で次、Ctrl+P で前）。⌘.（Ctrl+.）で修正候補を当てる。上の「vim」で vim のキーになり、`:w` で保存、`:q` でウィンドウを閉じる。
- Ctrl+W の後に h・j・k・l（か矢印）で隣のウィンドウへ、もう一度 Ctrl+W で次へ移る。Windows と Linux の Chrome ではタブが閉じるので使えない。
- ウィンドウは格子に並ぶ。間の線を引いて大きさを変え、帯を引いてほかのウィンドウの上で放すと場所が変わる。「格子に並べる」を切ると、好きな場所に置ける。
- 一覧の「flow」の ＋ で、空の flow ができて図で開く。「＋ 箱」でほかの flow を子に入れ、線でつなぐと、全体が一つの flow になる。同じ色の印が同じ flow で、子のウィンドウには親の名前が出る。「＋ 入力」で、つまみや鍵盤などの入力を足し、箱を選ぶと名前と範囲を変えたり、消したりできる。
- flow のウィンドウは、コード、図、GUI を切り替える。図では、丸から丸へ引くと線がつながり、線か箱を選んで Delete で消す。箱の名前と、入力の行は、二度押すと書ける。⌘Z で戻る。箱を ▸ で開くと、その部品のつまみとコードが出る。つまみは鳴らしたまま回せ、手を放すとコードの数になる。変わるのはコードの字だけ。
- 「書き出す」で、その flow を、つながりの全体ごと C か WASM にする。プロジェクトの `target/kobo/` に入る（見本ではできない）。
- flow のつまみの位置は、保存した時に `onsa-kobo.knobs.json` に書く。「default にする」で、その値がコードに入る。
- ウィンドウの場所は、保存した時に、プロジェクトのフォルダの `onsa-kobo.json` に書く。消しても、並べ直して開ける。
- 「見本を開く」は `examples/first` をメモリに開く。保存しても、ディスクには書かない。
- `http://localhost:5170/?check` は、開く、鳴らす、回す、書き間違える、直す、何枚も並べる、保存するまでを一度に通し、結果と測った時間を出す。
- テストは `npm test`、型の検査は `npm run check`。

## 文書

- 計画: [`docs/plan.md`](docs/plan.md)
- 開発の文書の地図: [`docs/README.md`](docs/README.md)
