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
 */

import type { GraphNode, PortSide } from '../core/graph';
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
