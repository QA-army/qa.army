import { transformE2eCoreSource } from './runner-cause.mjs';

export async function load(url, context, nextLoad) {
  const loaded = await nextLoad(url, context);
  if (typeof loaded.source !== 'string' && !Buffer.isBuffer(loaded.source)) return loaded;
  const source = transformE2eCoreSource(url, loaded.source.toString());
  if (source === loaded.source.toString()) return loaded;
  return { ...loaded, source };
}
