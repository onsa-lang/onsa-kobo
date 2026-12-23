// Which files of a folder make the package (onsalang spec §15.1). The compiler sorts them out itself;
// this only keeps out what it never reads.

export const MANIFEST = 'onsa.toml';

export function isProjectFile(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return name === MANIFEST || (name.endsWith('.onsa') && !name.startsWith('.'));
}

export function skipsDirectory(path: string): boolean {
  return path === 'target' || path.slice(path.lastIndexOf('/') + 1).startsWith('.');
}
