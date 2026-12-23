// Which files of a folder make the package (onsalang spec §15.1). The compiler sorts them out itself;
// this only keeps out what it never reads. The one file more is of Onsa Kobo itself.

export const MANIFEST = 'onsa.toml';
/** Where the windows are (KD-18). The compiler never sees it. */
export const LAYOUT = 'onsa-kobo.json';

export function isProjectFile(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return path === LAYOUT || name === MANIFEST || (name.endsWith('.onsa') && !name.startsWith('.'));
}

export function skipsDirectory(path: string): boolean {
  return path === 'target' || path.slice(path.lastIndexOf('/') + 1).startsWith('.');
}
