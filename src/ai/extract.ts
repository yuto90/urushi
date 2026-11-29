export function extractYamlText(text: string): string {
  let value = text.trim();
  const fence = value.match(/```(?:yaml|yml)?\s*([\s\S]*?)```/i);
  if (fence) value = fence[1].trim();
  const root = /^(?:version|meta|background|charts|slides):/m.exec(value);
  if (root) value = value.slice(root.index);
  return value.trim();
}
