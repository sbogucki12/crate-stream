/** Minimal Netlify `_headers` parser: path line, then indented `Name: value`. */
export function parseHeaders(text: string): Map<string, Record<string, string>> {
  const rules = new Map<string, Record<string, string>>();
  let current: Record<string, string> | null = null;
  for (const line of text.split('\n')) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      if (rules.has(line.trim())) throw new Error(`Duplicate rule ${line.trim()}`);
      current = {};
      rules.set(line.trim(), current);
      continue;
    }
    const i = line.indexOf(':');
    if (!current || i < 0) throw new Error(`Malformed _headers line: ${line}`);
    const name = line.slice(0, i).trim();
    if (name in current) throw new Error(`Duplicate header ${name}`);
    current[name] = line.slice(i + 1).trim();
  }
  return rules;
}
