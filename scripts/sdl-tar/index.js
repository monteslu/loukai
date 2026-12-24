// SDL 0.11 pipes its release archive into tar.extract() and waits for
// 'finish'. Tar 8 instead accepts an async iterable and returns a promise.
// Limit this adapter to the SDL installer until it supports the new API.
import { PassThrough, Writable } from 'node:stream';
import { extract as unpack } from 'tar';

export function extract({ C }) {
  const input = new PassThrough();
  const done = unpack({
    cwd: C,
    input,
    strict: true,
    // Linux ships an extra linker alias through a symlink chain.
    // The runtime loads the versioned SONAME directly.
    filter: (name, entry) => name !== 'libSDL2.so' || entry.type !== 'SymbolicLink',
  });
  const target = new Writable({
    write(chunk, encoding, callback) {
      input.write(chunk, encoding, callback);
    },
    final(callback) {
      input.end();
      done.then(() => callback(), callback);
    },
    destroy(error, callback) {
      input.destroy();
      callback(error);
    },
  });
  done.catch((error) => target.destroy(error));
  return target;
}
