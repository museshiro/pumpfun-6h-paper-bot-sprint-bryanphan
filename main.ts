// Entrypoint bot: early-burst sniper untuk pump.fun replay (agent-fun/replay/v2).
// Grader menjalankan `node /bot/main.ts`; strategi ada di strategy.ts, shim
// protokol di vendor/agentfun-bot.ts (copy byte-for-byte dari kit).
// Parameter final (hasil sweep dev): entry +125% / 88% buy / 20 trade,
// stake 0,4 SOL, TP +30% / SL -10% / trailing 25% / time-stop 150 slot;
// backtest dev +0,839 SOL, 36 coin, win rate 52,8%.

import { runBot } from './vendor/agentfun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
