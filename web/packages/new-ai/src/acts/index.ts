// The phases with a trained model of the shape of models/general-action.ts: one weights file each, never one model for several phases.
// What belongs to one phase is in four files of its own: src/acts/<phase>.ts (what its moves are and say: kinds, plans, actOf), experts/<phase>.ts (lists
// them, plays them), scripts/acts/<phase>.ts (which decisions and moves become lessons) and its own tests. From there on everything is shared:
//   node scripts/acts.ts <folder> <seed> <games> --phase=<phase> --judge=...     lessons
//   node scripts/deal-acts.ts <file> <games>                                     their cards
//   python3 training/movement.py <files> --start weights/general-judge-2.json --out <weights>     training, checks and exams
//   node scripts/match.ts <judge>+shoot:<weights>[:<keep>] ...                   matches (+fight:, +command:)
import { createGeneralActionModel } from '../models/general-action.ts';
import type { ActModel, ActPhase, GeneralActionWeights } from '../models/general-action.ts';
import type { Expert } from '../experts/types.ts';
import { commandPart } from './command.ts';
import { fightPart } from './fight.ts';
import type { ActPart } from './part.ts';
import { shootingPart } from './shooting.ts';

export type { ActPart, Idea } from './part.ts';

export const ACTS: Readonly<Record<ActPhase, ActPart>> = { shooting: shootingPart, fight: fightPart, command: commandPart };

/** Weights say which phase they are for; another phase's are refused. */
export const createActModel = (phase: ActPhase, k: GeneralActionWeights): ActModel => createGeneralActionModel(k, ACTS[phase].card);

/** The phase's expert with its trained model, for createBrain({ experts: { [phase]: ... } }). Its nudges belong off (leanings.ts withoutNudges). */
export const createActExpert = (phase: ActPhase, model: ActModel, keep = 3): Expert => ACTS[phase].expert({ model, keep });
