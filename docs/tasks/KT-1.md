+++
status = "PLAN"
kind = "work"
depends = ["KD-3"]
+++
# KT-1 app の土台と、コンパイラの作り方

- 内容:
  - `app/` に、起動、型の検査、テストの命令を用意する。
  - `compiler/` に、使う onsalang のコミットと、そこから `.wasm` と `onsa_web.js` を作る命令を置く。手元に onsalang があればそれを使える。作った物は git が無視する。
- 終わりの条件: 新しく clone した所から、書いてある手順だけでページが開き、コンパイラの版の字が出る。
- 結果:
