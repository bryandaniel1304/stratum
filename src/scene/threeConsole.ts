import { setConsoleFunction } from 'three';

/**
 * @react-three/fiber 9.8 (the latest stable release) still builds its frame clock on THREE.Clock,
 * which three r18x reports as deprecated whenever a Canvas mounts. The message concerns the
 * library's internals, not this app, so exactly that one is dropped; every other three.js log,
 * warning and error is forwarded unchanged.
 */
const DROPPED = ['THREE.Clock: This module has been deprecated'];

setConsoleFunction((type: 'log' | 'warn' | 'error', message: string, ...params: unknown[]) => {
  if (typeof message === 'string' && DROPPED.some((d) => message.startsWith(d))) return;
  console[type](message, ...params);
});
