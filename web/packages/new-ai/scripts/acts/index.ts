// Every phase's lessons, by phase.
import type { ActPhase } from '../../src/models/general-action.ts';
import { commandHook } from './command.ts';
import { fightHook } from './fight.ts';
import type { Hook } from './hook.ts';
import { shootingHook } from './shooting.ts';

export const HOOKS: Readonly<Record<ActPhase, Hook>> = { shooting: shootingHook, fight: fightHook, command: commandHook };
