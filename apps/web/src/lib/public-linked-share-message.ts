export const formatPublicLinkedShareMessage = (
  template: string | null,
  values: { memoTitle: string; authorName: string },
  fallback: string,
): string => {
  const message = template?.trim();
  if (!message) return fallback;
  return message.replace(/\{(memoTitle|authorName)\}/g, (_match, key: keyof typeof values) => values[key]);
};
