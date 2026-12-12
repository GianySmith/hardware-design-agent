export function normalizeSourceQuote(text: string): string {
  return text.replace(/[！-／：-＠［-｀｛-～]/gu, punctuation => String.fromCharCode(punctuation.charCodeAt(0) - 0xfee0))
    .replace(/[。｡]/gu, '.')
    .replace(/､/gu, '、')
    .replace(/\s+/gu, ' ')
    .trim();
}

export function sourceSentences(requirement: string): string[] {
  return (requirement.match(/[^。！？!?\r\n]+[。！？!?]?/g) ?? []).map(sentence => sentence.trim()).filter(Boolean);
}
