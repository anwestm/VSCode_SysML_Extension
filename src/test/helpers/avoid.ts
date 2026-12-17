/**
 * libavoid for tests (Node): loaded once from node_modules. SYSML_ROUTER=elk
 * leaves it out, to compare with ELK's own routes.
 */

import * as path from 'path';
import type { AvoidModule } from '../../diagram/layout/avoidRouter';

let loaded: Promise<AvoidModule | undefined> | undefined;

// An ES module from CommonJS: a real dynamic import, not one TypeScript turns into require().
const importEsm = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<{ AvoidLib: { load(file?: string): Promise<void>; getInstance(): AvoidModule } }>;

export function loadAvoid(): Promise<AvoidModule | undefined> {
    if (process.env.SYSML_ROUTER === 'elk') return Promise.resolve(undefined);
    loaded ??= (async () => {
        const dist = path.resolve(__dirname, '../../../node_modules/libavoid-js/dist');
        const { AvoidLib } = await importEsm(path.join(dist, 'index-node.mjs'));
        await AvoidLib.load(path.join(dist, 'libavoid.wasm'));
        return AvoidLib.getInstance();
    })();
    return loaded;
}
