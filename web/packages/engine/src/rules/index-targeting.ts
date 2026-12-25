// Targeting barrel (checklist 2.2): engagement predicates (the real EngagementDeps),
// visibility (LoS, 13.09 hidden), target eligibility, the 11e shooting types,
// validate_shoot and charge declaration targets.
export * from './engagement.ts';
export * from './visibility.ts';
export * from './targeting.ts';
export * from './targeting-deps.ts';
export * from './charge-targets.ts';
export * from './shootingtypes/index.ts';
export * from '../validate/shoot.ts';
