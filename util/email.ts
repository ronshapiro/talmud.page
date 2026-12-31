const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function isValidEmail(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 254) {
    return false;
  }
  if (trimmed.includes("..")) {
    return false;
  }
  const parts = trimmed.split("@");
  if (parts.length !== 2) {
    return false;
  }
  const [localPart, domain] = parts;
  if (!localPart || !domain || localPart.length > 64) {
    return false;
  }
  if (localPart.startsWith(".") || localPart.endsWith(".")) {
    return false;
  }
  if (domain.startsWith(".") || domain.endsWith(".")
      || domain.startsWith("-") || domain.endsWith("-")) {
    return false;
  }
  return EMAIL_PATTERN.test(trimmed);
}
