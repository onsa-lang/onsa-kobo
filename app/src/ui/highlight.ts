// The colours of the code. Only the words are looked at (onsalang spec §2): no token of Onsa goes over
// the end of a line, so each line stands alone. What a name means is not known here.

const KEYWORDS = new Set((
  'fn rt flow par struct enum trait impl effect blocking handler handle with uses let var if else match for in while '
  + 'break continue return pub priv use extern unsafe target test assert const type as at inout move self Self true false '
  + 'when reset_if clock ser static'
).split(' '));

export type Colour = 'comment' | 'string' | 'number' | 'keyword' | 'type' | 'attribute' | 'instance';

const TOKEN = new RegExp([
  '(?<comment>//.*)',
  '(?<string>"(?:[^"\\\\]|\\\\.)*"?|\'(?:[^\'\\\\]|\\\\.)*\'?)',
  '(?<number>\\b\\d[\\w]*(?:\\.\\d[\\w]*)?(?:(?<=[eE])[+-]\\d+)?)',
  '(?<attribute>@\\w+)',
  // An instance keeps a state, a function does not: the `~` is what tells them apart.
  '(?<instance>\\w+~)',
  '(?<word>[A-Za-z_]\\w*)',
].join('|'), 'g');

export function colours(line: string): { from: number; to: number; colour: Colour }[] {
  const found: { from: number; to: number; colour: Colour }[] = [];
  for (const match of line.matchAll(TOKEN)) {
    const [name] = Object.entries(match.groups!).find(([, text]) => text !== undefined)!;
    const text = match[0];
    let colour = name as Colour | 'word' | undefined;
    if (colour === 'word') {
      // After a dot a keyword is a name.
      if (KEYWORDS.has(text) && line[match.index - 1] !== '.') colour = 'keyword';
      else colour = /^[A-Z]/.test(text) ? 'type' : undefined;
    }
    if (colour) found.push({ from: match.index, to: match.index + text.length, colour: colour as Colour });
  }
  return found;
}
