/**
 * Tags: words or short phrases an icon can be found by besides its name ("trash" finds delete).
 * The same rules as tagsField in api/src/icons.php.
 */
export const MAX_TAGS = 30;
export const MAX_TAG_LENGTH = 40;
const TAG = /^[\p{L}\p{N}][\p{L}\p{N} -]*$/u;

/** Lowercase, spaces collapsed, empty ones and duplicates dropped; order kept. */
export function normalizeTags(list) {
  const tags = list.map((tag) => tag.replace(/\s+/gu, " ").trim().toLowerCase()).filter(Boolean);
  return [...new Set(tags)];
}

/** Why the tags can't be saved, or "" if they can. */
export function tagsProblem(tags) {
  const bad = tags.find((tag) => tag.length > MAX_TAG_LENGTH || !TAG.test(tag));
  if (bad) return `“${bad}” isn't a tag: use letters, digits, spaces and hyphens (at most ${MAX_TAG_LENGTH}).`;
  if (tags.length > MAX_TAGS) return `At most ${MAX_TAGS} tags.`;
  return "";
}

/** What's typed in the Tags field (comma-separated) as a list. */
export const parseTags = (text) => normalizeTags(text.split(","));
export const formatTags = (tags) => tags.join(", ");
export const sameTags = (a, b) => formatTags(a) === formatTags(b);

/** src/tags.json's text: one icon a line, by name, icons without tags left out. */
export function formatTagsFile(all) {
  const names = Object.keys(all).filter((name) => all[name]?.length).sort();
  return `{\n${names.map((name) => `  ${JSON.stringify(name)}: ${JSON.stringify(all[name])}`).join(",\n")}\n}\n`;
}
