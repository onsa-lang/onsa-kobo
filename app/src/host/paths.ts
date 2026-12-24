// Which files of a folder make the package (onsalang spec §15.1). The compiler sorts them out itself;
// this only keeps out what it never reads. The files more are of Onsa Kobo itself.

export const MANIFEST = 'onsa.toml';
/** Where the windows are (KD-18). The compiler never sees it. */
export const LAYOUT = 'onsa-kobo.json';
/** Where the knobs stand (KD-6). */
export const KNOBS = 'onsa-kobo.knobs.json';
/** What is played over time: the tempo, the loop, the notes (KD-6). */
export const SONG = 'onsa-kobo.song.json';

/** Of Onsa Kobo itself: no source, and not in the list of the files. */
export const isOwnFile = (path: string): boolean => path === LAYOUT || path === KNOBS || path === SONG;

export function isProjectFile(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return isOwnFile(path) || name === MANIFEST || (name.endsWith('.onsa') && !name.startsWith('.'));
}

export function skipsDirectory(path: string): boolean {
  return path === 'target' || path.slice(path.lastIndexOf('/') + 1).startsWith('.');
}
