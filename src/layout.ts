// The "Label each rule" layout of the text sent to the model. Every family (or
// mode without one) starts with a heading naming it and the levels that are on,
// then those levels, then the family's 0, which explains how it works. The
// mode texts themselves are sent as written.
import { familyOf } from './search';

interface SentMode { name: string; description: string }

/** "Tiny Treatment 3: Wary" -> { level: 3, title: "Wary" }. */
function levelOf(name: string): { level: number; title: string } {
  const m = name.match(/^.*?\S\s+(\d+)\s*:\s*(.*)$/);
  return m ? { level: Number(m[1]), title: m[2].trim() || m[1] } : { level: 0, title: name };
}

/** One block of text per family or loose mode. `modes` has families together, in level order. */
export function labelledRules(modes: SentMode[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < modes.length;) {
    const family = familyOf(modes[i].name);
    if (!family) {
      out.push(`## ${modes[i].name}\n${modes[i].description}`);
      i++;
      continue;
    }
    const masters: string[] = [];
    const levels: Array<{ title: string; text: string }> = [];
    for (; i < modes.length && familyOf(modes[i].name) === family; i++) {
      const { level, title } = levelOf(modes[i].name);
      if (level === 0) masters.push(modes[i].description);
      else levels.push({ title, text: modes[i].description });
    }
    const lines = [`## ${family}${levels.length ? `: ${levels.map((l) => l.title).join('; ')}` : ''}`];
    // One level needs no label of its own: the heading already names it.
    for (const l of levels) lines.push(levels.length > 1 ? `${l.title}: ${l.text}` : l.text);
    if (masters.length) lines.push(`${levels.length ? 'How this works: ' : ''}${masters.join(' ')}`);
    out.push(lines.join('\n'));
  }
  return out;
}
