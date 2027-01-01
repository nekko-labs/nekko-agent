import { skillInvocation, skillsTurnText, type QueuePayload, type SkillDef } from '@nekko-agent/shared';

/** What a turn with these skills sends: the text (every template, then the user's words) and the record kept on the message. */
export function skillTurnFields(skills: readonly SkillDef[], input: string): { text: string; skill?: ReturnType<typeof skillInvocation> } {
  const skill = skillInvocation(skills, input);
  return { text: skillsTurnText(skills.map((s) => s.template), input), ...(skill ? { skill } : {}) };
}

/** A prompt to run after the current reply: plain text when it has nothing else, else the payload with its skills, images and videos. */
export function queuedPayloadFor(text: string, images: string[], skills: readonly SkillDef[], videos: string[] = []): QueuePayload | string {
  const trimmed = text.trim();
  if (!images.length && !videos.length && !skills.length) return trimmed;
  const { text: full, skill } = skillTurnFields(skills, trimmed);
  // Only the built-in review asks the daemon to read current summaries at dispatch.
  const queuedSkill = skill && skills.some((s) => s.id === 'unfinished') ? { ...skill, reviewUnfinished: true } : skill;
  return { text: full, ...(images.length ? { images } : {}), ...(videos.length ? { videos } : {}), ...(queuedSkill ? { skill: queuedSkill } : {}) };
}
