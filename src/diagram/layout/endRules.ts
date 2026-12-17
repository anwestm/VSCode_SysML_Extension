/**
 * Where edges and ports may meet a node: the one source of these rules for
 * every way a diagram is laid out. ELK's automatic layout (layout.ts) gives
 * them to ELK as port sides; positions placed by hand (pinned.ts, editing.ts,
 * the webview editor) and swimlanes (laneLayout.ts) keep to them when they
 * route or place things themselves. Layout checks in the tests assert them
 * for every fixture, laid out automatically and after every drag.
 *
 * - A port sits on the left or right side of its node, never on the top or
 *   bottom, in every layout direction (diagrams are made for documents).
 * - An edge meets a fork or join bar on one of its long sides, whichever way
 *   the bar lies (8.2.3.17, Table 15).
 * - Where edges are routed after the nodes are placed (avoidRouter.ts), they
 *   keep to the flow as ELK's layers do: an edge leaves a node on the side
 *   ahead in the flow and arrives on the side behind it; a decision or merge
 *   diamond may also be left or met at its side vertices, and a symbol
 *   (diamond, start, done, dot) is met at the middle of a side: its vertex or
 *   the outermost point of its circle.
 */

import type { GraphNode, PortSide } from '../core/graph';
import { CATALOGUE } from '../notation/catalogue';
import { isBar } from './measure';

/** The sides a port may sit on. */
export const PORT_SIDES: readonly PortSide[] = ['left', 'right'];

/** The sides an edge may meet `node` by when it is `size` big; undefined: any side. */
export function nodeEndSides(node: GraphNode, size: { readonly width: number; readonly height: number }): readonly PortSide[] | undefined {
    if (isBar(node)) return size.width >= size.height ? ['top', 'bottom'] : ['left', 'right'];
    return undefined;
}

/** True when a port may sit on `side`. */
export function isPortSide(side: PortSide): boolean {
    return PORT_SIDES.includes(side);
}

/** The way a layout's flow runs, as ELK's direction. */
export type Flow = 'DOWN' | 'RIGHT';

/**
 * The sides an edge may leave `node` by (`out`) or arrive at it by (`in`), in a
 * layout whose flow runs `flow`; the first is the one it prefers.
 */
export function flowEndSides(node: GraphNode, size: { readonly width: number; readonly height: number }, way: 'out' | 'in', flow: Flow): readonly PortSide[] {
    const [behind, ahead]: PortSide[] = flow === 'DOWN' ? ['top', 'bottom'] : ['left', 'right'];
    const across: PortSide[] = flow === 'DOWN' ? ['left', 'right'] : ['top', 'bottom'];
    const best = way === 'out' ? ahead : behind;
    const allowed = nodeEndSides(node, size);
    if (allowed) return allowed.includes(best) ? [best] : allowed;
    const notation = CATALOGUE[node.production];
    if (notation?.kind === 'node' && notation.shape === 'diamond') return [best, ...across];
    return [best];
}

/** True when edges meet `node` at the middle of a side (a symbol other than a bar), not spread along it. */
export function meetsAtMiddle(node: GraphNode): boolean {
    const notation = CATALOGUE[node.production];
    return notation?.kind === 'node' && notation.shape !== 'bar' && notation.shape !== 'rect'
        && notation.shape !== 'actor' && notation.shape !== 'proxy' && notation.shape !== 'lifeline';
}
