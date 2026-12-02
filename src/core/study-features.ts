export interface StudyFeatures {
  hesitationFilter: boolean;
  targetPace: boolean;
  recallDraft: boolean;
  foundationLadder: boolean;
  keywordBuildUp: boolean;
  compareView: boolean;
  interviewKeywordCheck: boolean;
}

export const DEFAULT_STUDY_FEATURES: Readonly<StudyFeatures> = Object.freeze({
  hesitationFilter: true,
  targetPace: true,
  recallDraft: true,
  foundationLadder: true,
  keywordBuildUp: true,
  compareView: true,
  interviewKeywordCheck: true,
});

export function parseStudyFeatures(value: unknown): StudyFeatures {
  const features = { ...DEFAULT_STUDY_FEATURES };
  if (!value || typeof value !== "object") return features;
  const raw = value as Record<string, unknown>;
  for (const key of Object.keys(features) as (keyof StudyFeatures)[]) {
    features[key] = raw[key] !== false;
  }
  return features;
}
