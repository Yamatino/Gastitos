export function sanitizeDescription(description: string): string {
  return description
    .trim()
    .replace(/[<>]/g, '') // Remove potential HTML tags
    .slice(0, 200);
}

export function sanitizeCategoryName(name: string): string {
  return name
    .trim()
    .replace(/[<>]/g, '')
    .slice(0, 50);
}
