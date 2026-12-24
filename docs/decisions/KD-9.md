+++
status = "DECIDED"
decided = 2026-12-23
+++
# KD-9 単体版は、ブラウザのページから作る

- 問い: 単体版（KD-8）を、ブラウザのページにするか、手元に入れるアプリにするか。
- 決定: ページから（2026-12-23、利用者「ブラウザのページからかな。Macアプリは署名が必要だし。」）。アプリにするか、いつするかは決めていない。
- 後でアプリに包めるように、ファイル、音の出口、MIDI は初めから一つの口（入れ物の口）を通し、画面やプロジェクトのデータから直接呼ばない。
- アプリを考え直す目安は、次のどれかが要るとき。
  - ほかのプラグイン（CLAP など）を中で鳴らす。ページからはできない。
  - 音の遅れを、ブラウザに頼む形より詰める。ページは希望を伝えられるだけで、決めるのはブラウザ（<https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/AudioContext>）。実際の遅れは段 1 で測る（KT-7）。
  - 3 つ以上の音を同時に入れる。Mac の Chrome は 2 つしか渡さないらしい（[KD-31](KD-31.md)。実機では未確認）。その時は、画面と flow はそのままで、音の部分だけをアプリにする形も考える。
- アプリにするときの控え: Mac で配るには署名と Apple の審査が要る（<https://electronjs.org/docs/latest/tutorial/code-signing>）。Electron は Chromium を中に持つので Chrome のページを移しやすい。Tauri は小さいが、Mac では Safari と同じ系統の部品で動く（<https://v2.tauri.app/reference/webview-versions/>）。
