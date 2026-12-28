import { listWorkspace, locateFile, readLocated, readLocatedBytes } from './workspace.mjs';

export function diskSource(root, listing = () => listWorkspace(root)) {
  return {
    locate: (input, options) => locateFile(root, input, options),
    read: readLocated,
    readBytes: readLocatedBytes,
    readMany: (files, limit) => Promise.all(files.map((file) => readLocated(file, limit).catch(() => null))),
    list: async () => (await listing()).files,
  };
}
