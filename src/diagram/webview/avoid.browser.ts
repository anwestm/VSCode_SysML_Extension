/**
 * libavoid in a webview: its WebAssembly is fetched from the extension
 * (media/vendor/libavoid.wasm, given by the page). If it cannot be loaded,
 * diagrams are drawn with ELK's routes, and the reason goes to the console.
 */

import { AvoidLib } from 'libavoid-js';
import type { AvoidModule } from '../layout/avoidRouter';

export async function loadAvoid(wasmUrl: string | undefined): Promise<AvoidModule | undefined> {
    if (!wasmUrl) return undefined;
    try {
        await AvoidLib.load(wasmUrl);
        return AvoidLib.getInstance();
    } catch (error) {
        console.warn('SysML: libavoid could not be loaded; edges are drawn with ELK\'s routes.', error);
        return undefined;
    }
}
