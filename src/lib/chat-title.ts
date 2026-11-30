export function chatTitleFromPrompt(prompt: string): string {
  const title = prompt.replace(/[\p{Cc}\s]+/gu, " ").trim();
  const characters = Array.from(title);
  return characters.length > 48
    ? `${characters.slice(0, 47).join("").trimEnd()}…`
    : title;
}
