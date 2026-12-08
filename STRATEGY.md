# Strategi: Early-Burst Sniper (selektif)

Bot paper-trading untuk replay pump.fun 6 jam (`pumpfun-replay/v2`,
`pumpfun-forward-6h`). Modal kertas 10 SOL, maksimal 5 posisi terbuka, tanpa
short/leverage. Bot hanya membaca pesan `hello`, `batch`, lalu membalas
`orders` tiap `slot` lewat shim `vendor/agentfun-bot.ts`.

## Ide

Dari ukur dataset dev: koin baru yang meledak naik biasanya jatuh lagi dalam
puluhan slot, tapi sebagian kecil lari jauh lebih tinggi. Entry longgar (beli
semua yang naik +35%) terbukti rugi: win rate ~25% dan fee 1,25% + 105.000
lamports per transaksi memakan edge. Yang bekerja justru **selektivitas
ekstrem**: hanya beli koin yang ledakannya sudah besar DAN hampir semua
tradenya buy, lalu keluar cepat dengan TP/SL/trailing/time-stop.

## Aturan entry (satu buy per mint, tidak pernah beli ulang)

Untuk tiap kurva, bot melacak dari event `CreateEvent`/`TradeEvent`: slot
dibuat, harga awal `p0`, jumlah trade, porsi buy, pembeli berbeda, volume beli,
dan cadangan SOL riil. Entry bila semua terpenuhi:

- Umur kurva ≤ 2400 slot sejak dibuat.
- Minimal 20 trade, harga naik ≥ +125% vs `p0`.
- Minimal 88% trade adalah buy, minimal 3 pembeli berbeda.
- Volume beli kumulatif ≥ 0,3 SOL; cadangan SOL riil ≥ 2 SOL (likuiditas).
- Stake 0,4 SOL, dipotong ke 0,9% cadangan SOL riil (cap ukuran order harness
  100 bps per mint per reply); skip bila stake hasil potongan < 0,008 SOL.
- Kas bebas cukup dan posisi terbuka < 5.
- Drawdown ekuitas dari puncak < 20% (bila lewat, berhenti buka posisi baru).

## Aturan exit (jual seluruh posisi)

Harga entry dicatat dari fill buy (`quote_lamports / token_amount`). Tiap
batch, untuk tiap posisi:

- Take-profit +30% dari harga entry.
- Stop-loss −10%.
- Trailing stop 25% dari harga puncak sejak entry.
- Time-stop: jual setelah 150 slot sejak fill, apa pun harganya.
- Sell yang masih pending (fill datang 2 slot kemudian) tidak dikirim ulang.

## Determinisme

100% deterministik: tidak ada jam, random, network, atau iterasi unordered
(`Map`/`Set` dipakai dalam urutan insert). Dua eksekusi grader menghasilkan
action log yang identik byte-for-byte.

## Parameter (`DEFAULT_PARAMS` di `strategy.ts`)

| Parameter | Nilai |
| --- | --- |
| stakeLamports | 400.000.000 (0,4 SOL) |
| minStakeLamports | 8.000.000 |
| maxAgeSlots | 2400 |
| minTrades | 20 |
| entryGain | 1,25 (+125%) |
| minBuyShare | 0,88 |
| minBuyers | 3 |
| minBuyVolLamports | 300.000.000 |
| minRealSolLamports | 2.000.000.000 |
| recentGain | 0 (filter momentum lanjutan dimatikan: merugikan) |
| takeProfit | 0,30 |
| stopLoss | 0,10 |
| trailStop | 0,25 |
| maxHoldSlots | 150 |
| maxSlippageBps | 500 |
| maxDrawdownStop | 0,20 |

## Hasil backtest lokal (mesin simulasi kit, dataset dev)

Perjalanan dari parameter awal ke final (semua pada seed dev):

- v1 longgar (entry +35%, stake 0,02 SOL): **−0,441 SOL**, 411 trip, win 25,3%.
- Sweep exit + entry: selektivitas menaikkan hasil ke −0,071 lalu +0,006.
- Naik stake 0,2 → 0,4 SOL + TP 0,4: +0,292 → +0,628 (mean 6 fail-key).
- Final (entry +125% / 88% buy / 20 trade, TP +30%, SL −10%):
  **+0,845 SOL** (grade-local resmi, seed dev), 74 fills, 37 coin, 37 round
  trip, win rate 51,4%, max drawdown 0,019, 12 rejected, 1 failed tx.
  Interval 90% bootstrap: +0,236 s.d. +1,580 SOL. Pada fee 2x: +0,614 SOL.
  (Simulasi lokal memberi +0,839 SOL / 36 coin — selisih kecil karena port
  simulasi vs engine harness asli; angka grade-local yang dipakai.)
- Robustness: 6 fail-key berbeda → net +0,713 s.d. +1,404 (mean +0,903,
  terburuk +0,713); tanpa failed-tx +0,846; pada fee 2x (sim lokal) +0,347.
- Ketergantungan koin: 3 coin terbaik menyumbang 30% gain; tanpa ketiganya
  net tetap +0,43 SOL — tidak bergantung pada 1–2 koin saja.
- Determinisme terverifikasi: grade-local menjalankan bot 2x, "L1 regrade
  reproduced byte for byte" (action_log_sha256 4246b1108ebd2bc553fc38c641359c635d105935f6b2d9ca2f11def313863a64,
  sama persis pada run ulang setelah parameter dikembalikan).
- Stress test (grade-local --stress 10, block surrogates): median −0,38,
  p10 −0,84, p90 +0,14 SOL; 8 dari 10 copy rugi; skor dev di atas 9 dari 10
  copy. PERINGATAN JUJUR: skor dev sangat bergantung pada koin-koin window
  ini. Sebagai pembanding, varian longgar terdiversifikasi (252 trip, dev
  −0,195) pada --stress 5 memberi median −0,30 dengan 5/5 copy rugi — jadi
  median stress negatif BUKAN khas varian selektif ini saja, melainkan
  resampling blok memecah struktur temporal yang dieksploitasi semua strategi
  momentum; varian selektif tetap dipilih karena skor dev +0,845 vs −0,195
  dan ketahanan fail-key/fee-2x yang jauh lebih baik.

## Guardrail

- Coin berbeda dengan round trip ≥ 0,01 SOL: 37 (syarat ≥ 20) ✔
- Max drawdown 0,019 (syarat ≤ 0,50) ✔
- Net PnL > 0 SOL setelah semua fee ✔

## Kejujuran soal risiko

- Edge terkonsentrasi pada ambang sempit (20 trade, +125%, 88% buy): ambang
  18 trade atau 85% buy mengubah hasil drastis di dev. Final window memakai
  data 6 jam yang BARU, jadi angka dev bukan janji — tapi ketahanan diuji pada
  6 fail-key dan fee 2x, semuanya tetap positif.
- Bila window final kurang aktif, jumlah coin bisa turun mendekati batas 20;
  di dev ada margin 36 coin.
