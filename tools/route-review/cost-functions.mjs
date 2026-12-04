// Shared by native edge evaluation and the explanatory plots.
// Grade is rise/run (0.15 = 15%), never an angle in degrees.
export const sidehillPenalty = grade => grade ** 2 / 0.15;
export const steepGradePenalty = grade => Math.max(0, Math.abs(grade) - 0.35) ** 2;
export const spurPenalty = (slope, crest) => Math.min(1, slope / 0.15) / (1 + crest / 0.08);
