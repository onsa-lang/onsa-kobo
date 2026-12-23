+++
status = "PLAN"
kind = "work"
depends = ["KT-2"]
+++
# KT-5 試聴

- 内容: 選んだ flow を `audition` でビルドし、AudioWorklet で鳴らす。処理器は Kobo の側で書き、`.wasm` の中の表（onsalang の仕様 §14.4）だけを見て呼ぶ。flow の実体ごとに一つ持つ。panic は位置を付けて画面に出し、音を止める。鳴らし直すときは短く絞ってから切る。
- 終わりの条件: 仕様の例 `voice`（§17.4）が Chrome で鳴る。二つの実体を同時に鳴らすテストがある。
- 結果:
