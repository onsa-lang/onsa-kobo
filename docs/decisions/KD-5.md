+++
status = "OPEN"
before = "KT-3"
+++
# KD-5 最初に動かすブラウザと、プロジェクトを保存する場所

- 問い: ページ（KD-9）を段 1 でどのブラウザで動かし、ファイルをどこに置くか。
- 事実（2026-12-23 に確かめた）: 手元のフォルダを直接開いて書き戻せるのは Chrome と Edge だけで、Safari と Firefox には無い（<https://caniuse.com/mdn-api_window_showdirectorypicker>）。MIDI の機器とつなぐ仕組みは、Safari に無い（<https://web-platform-dx.github.io/web-features-explorer/features/web-midi>）。
- 案:
  1. Chrome で、手元のフォルダを直接開く。`onsa` のコマンド、git、ほかのエディタと同じファイルを使える。Safari と Firefox は、ブラウザの中に保存する形を公開の前に足す。
  2. ブラウザの中に保存し、書き出しと読み込みで出し入れする。どのブラウザでも同じに動くが、手元のファイルとの二重の管理になる。
- 推奨: 1。初めに使うのは作っている本人で、手元のプロジェクトをそのまま開けることが一番効く。ほかのエディタで変わったファイルは、画面に戻ったときに読み直す。
- 決定:
