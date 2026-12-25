// AI seat for local human-vs-AI play (AI4): protocol.ts explains the design.
//   main thread: new LocalGame(env, {...}); new AiSeatHost({game, port: worker, ...}); worker.onmessage = (e) => host.receive(e.data)
//   worker:      serveAiSeat(self, env)
//   UI:          let the human act when game.floor.awaitingHuman and game.waitingOn() is them (re-check on
//                floor.onQuiescent); a when-drawn card they answer: secondaryInteractionChoices
export * from './protocol.ts';
export { LocalGame, randomRng, replaceState } from './local-game.ts';
export type { GameEvent, LocalGameOptions } from './local-game.ts';
export { AiSeatHost } from './host.ts';
export { SeatFloor } from './floor.ts';
export { humanPrompts, pendingSaveDefender, secondaryInteractionChoices } from './prompts.ts';
export type { InteractionChoice } from './prompts.ts';
export type { FloorSeat } from './floor.ts';
export type { AiSeatHostOptions, SeatInfo } from './host.ts';
export { AiSeatWorker, serveAiSeat } from './worker-core.ts';
export type { AiSeatWorkerOptions } from './worker-core.ts';
export { lockstepContext, seededAiMemory, syncHash, syncView, rngOf } from './lockstep.ts';
export type { SeatEnv } from './lockstep.ts';
