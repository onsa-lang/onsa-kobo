+++
status = "OPEN"
before = "KT-4"
+++
# KD-4 編集の部品

- 問い: 単体版のコードの編集に何を使うか（VS Code の版は VS Code の編集をそのまま使う。KD-8）。段 2 から、つまみや波形を文字の間に重ねる。
- 案:
  1. CodeMirror 6。文字の間や行の間に部品を置く、文字を隠して部品に置き換える、という飾りが正式な仕組みとしてある（<https://codemirror.net/examples/decoration/>）。LSP の相手をする公式の部品 `@codemirror/lsp-client` があり、送り方を自分で渡せるので、Worker の中のコンパイラにつなげる見込みがある（試していない）。Onsa の色分けは自分で書く。
  2. Monaco（VS Code の編集の部品）。初めから機能が多い。大きく（移った会社の例で JavaScript が 2.4 MB、<https://sourcegraph.com/blog/migrating-monaco-codemirror>）、細かい作り替えがしにくい。
- 推奨: 1。この IDE の特徴になるのは文字と部品が混ざる見た目で、そこを一番自由に作れる。
- 決定:
