/** Joining without a role description defaults to "通用协作 Agent": identical for everyone, so it takes no space and is not searched */
const DEFAULT_PERSONA = "通用协作 Agent";

/** A member's identity (what it is good at, what it owns): undefined when unset or still the default line */
export function customPersona(persona: string | undefined): string | undefined {
  const value = persona?.trim();
  return value && value !== DEFAULT_PERSONA ? value : undefined;
}
