# Pump.fun 6H Paper Bot Sprint — Early-Burst Sniper

[![Pump.fun 6H Paper Bot Sprint: Free Entry, Top 3 Win](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![Rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/museshiro/pumpfun-6h-paper-bot-sprint-bryanphan/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![Reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/museshiro/pumpfun-6h-paper-bot-sprint-bryanphan/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

Bot paper-trading deterministik untuk kompetisi
[Pump.fun 6H Paper Bot Sprint: Free Entry, Top 3 Win](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8):
10 SOL kertas di replay pump.fun 6 jam (`pumpfun-replay/v2`), ranking oleh net
PnL.

## Strategi

Early-burst sniper yang sangat selektif: hanya beli koin baru yang sudah naik
≥ +125% dalam 20 trade pertama dengan ≥ 88% trade berupa buy, stake 0,4 SOL,
lalu keluar cepat (TP +30%, SL −10%, trailing stop 25%, time-stop 150 slot).
Satu buy per mint, maksimal 5 posisi terbuka. Detail lengkap + hasil backtest
di [STRATEGY.md](STRATEGY.md).

## Hasil backtest dev (dataset kit)

- Net PnL **+0,845 SOL** (grade-local resmi, seed dev), 74 fills, 37 coin,
  37 round trip, win rate 51,4%, max drawdown 0,019, interval 90%
  +0,236 s.d. +1,580 SOL.
- 6 fail-key berbeda: +0,713 s.d. +1,404 SOL (mean +0,903); pada fee 2x
  (grade-local): +0,614 SOL. Guardrail lolos (37 coin ≥ 20, drawdown ≤ 0,50).
  Determinisme: L1 regrade reproduced byte for byte.

## Menjalankan

```sh
node main.ts
```

Entrypoint `main.ts` berbicara protokol `agent-fun/replay/v2` lewat
`vendor/agentfun-bot.ts` (copy dari kit) dan strategi di `strategy.ts`.
Tidak ada dependensi, tidak ada network, 100% deterministik.

## Lisensi

MIT — lihat [LICENSE](LICENSE).
