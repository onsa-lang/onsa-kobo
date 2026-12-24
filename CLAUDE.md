# Onsa Kobo

音声信号処理の言語 Onsa の IDE。言語とコンパイラは別のリポジトリ（`centrevillage/onsalang`）にある。

- 始めに `docs/README.md`（文書の地図と書き方）と `docs/plan.md`（段と、今どこにいるか）を読む。
- ここで作るのは単体版。VS Code の版は簡易な物で、単体版の作りをそれに合わせない（KD-8）。
- 作業は `dev` で行う。
- `status = "OPEN"` の決定は、利用者が決める。推奨は書いてよいが、決まった物として実装しない。
- onsalang とのつなぎ目は `docs/design/onsalang.md` にある物だけを使う。onsalang の決定は写さず、`onsalang S-1504` のように指す。
- コンパイラの `.wasm` をコミットしない（理由は `docs/design/onsalang.md`）。
- このリポジトリは公開なので、非公開のリポジトリの名前と中身を書かない。
- `app/` の作りは `docs/design/app.md`。push の前に、`app/` で `npm run check` と `npm test` を通す。
- 画面は後で Onsa に替えるかもしれない（KD-23）。状態と操作は `app/src/ui/` の外に置き、`ui/` は映して呼ぶだけにする。`ui/` の外から DOM と CodeMirror に触らない。
- 動く物に入る依存を足すときは、KD-3 の表に名前、数、理由を書く。
