// The Ork code that lives inside Godot's phases (checklist 3.2), for the phase
// ports to call at their Godot sites. See each file's header for what stays
// phase flow and what is here.

export * as orkCommandPhase from './command.ts';
export * as orkMovementPhase from './movement.ts';
export * as orkShootingPhase from './shooting.ts';
export * as orkFightPhase from './fight.ts';
