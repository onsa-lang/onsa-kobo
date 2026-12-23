# 配線の図を一つの flow に直せるかの確かめ

2026-12-23、onsalang の `dev` の `e40511430` の `onsa`（クラウドの Linux、x86-64）で行った。図から出るはずのコードを手で書いて通した。

部品は `parts.onsa` の `osc`・`filter`・`split`（出力が左右の struct）。`filter` を二つ使い、二つ目の出力を一つ目の入力へ戻した。

```onsa
use parts.{Wide, filter, osc, split}

@export
pub flow main_patch(
  @param(min: 20.0, max: 2000.0, default: 110.0, unit: "Hz", scale: "log", id: "osc1.pitch")
  osc1_pitch: F32 at param,
  @param(min: 20.0, max: 8000.0, default: 800.0, unit: "Hz", scale: "log", id: "filter1.cutoff")
  filter1_cutoff: F32 at param,
  @param(min: 20.0, max: 8000.0, default: 800.0, unit: "Hz", scale: "log", id: "filter2.cutoff")
  filter2_cutoff: F32 at param,
) -> Wide at sample {
  let osc1 = osc~(osc1_pitch)
  let back = prev~(^filter2)
  let filter1 = filter~(osc1 + 0.5 * back, filter1_cutoff)
  let filter2 = filter~(filter1, filter2_cutoff)
  let split1 = split~(filter2)
  split1
}
```

| 確かめたこと | 結果 |
|---|---|
| 上のコード | `check` と C のビルドが通る。`@export` の付いた flow を部品として呼べる |
| 遅れの無い輪（`filter1` が `filter2` を直接読む） | E0801。`prev~(^filter2)` を書くよう言われる |
| 音の出力を、つまみの入力（`at param`）へつなぐ | E0815。遅くする向きの変換は無い |
| つまみの ID に `osc1.pitch` のような点を使う | 通る（仕様 §11.7） |
| 部品に、flow と同じ名前を付ける（`let filter = filter~(x, c)`） | E0801。名前を変える必要がある |
| 輪の無い鎖（`osc` → `filter`）を、別々に計算した結果と、一つの flow にした結果 | 4,800 サンプルの全てがビットで一致 |
| C の出力 | `@export` の付いた flow の全てが、一組の `p_p.c`・`p_p.h` に入る。一つだけを選ぶ引数は無い |
| `onsa interface --json` | flow ごとに `export` の印が出る。ウィンドウを作る flow を選べる |
