/**
 * Routes every edge of a diagram with libavoid (Adaptagrams; libavoid-js, a
 * WebAssembly build), whoever placed the nodes: ELK's automatic layout or the
 * user (pinned.ts). One router for all edges, so a rule holds the same way in
 * every layout.
 *
 * Nodes and ports are obstacles. An edge meets a node or port at a connection
 * pin whose visibility direction is the side it is on, so the rules of
 * endRules.ts become pins: a node gets pins only on the sides an edge may meet
 * it by, a port only on its outer side (or its inner side, towards a part
 * nested in its owner). A node's pins on a side are spread along it, one edge
 * each; a port's pin is shared, so its edges leave it together. A symbol's
 * edges meet at the middle of its sides.
 *
 * An end inside a node (a part nested in a part) is routed out through the
 * nodes holding it: libavoid starts a route inside the obstacles it is in.
 */

import type { Avoid, ConnDirFlags, ConnRef, ShapeRef } from 'libavoid-js';
import type { PortSide } from '../core/graph';
import type { Box, Point } from './geometry';

/** The loaded libavoid module (`AvoidLib.getInstance()`). */
export type AvoidModule = Avoid;

/** An end of an edge: a node (meeting it only by `sides`, if given), or a port on a side of its node. */
export type AvoidEnd =
    | {
        readonly kind: 'node'; readonly id: string;
        /** The sides an edge may leave it by and arrive at it by (endRules.ts `flowEndSides`), the first preferred. */
        readonly sides: { readonly out: readonly PortSide[]; readonly in: readonly PortSide[]; readonly free: readonly PortSide[] };
        /** Met at the middle of a side (a symbol), not along it. */
        readonly middle?: boolean;
    }
    | { readonly kind: 'port'; readonly id: string; readonly side: PortSide; readonly inward: boolean };

export interface AvoidEdge {
    readonly id: string;
    readonly source: AvoidEnd;
    readonly target: AvoidEnd;
    /** Edges with the same group meet their target at one shared point (a merged generalization). */
    readonly group?: string;
    /** Laid out against the flow (a definition above its usage): it leaves its source behind and arrives ahead. */
    readonly reversed?: boolean;
    /** Not part of the flow (an overlay edge ELK did not lay out): it may meet its nodes on any side. */
    readonly free?: boolean;
    /** Obstacles the edge goes through: the nodes holding its ends (libavoid cannot enter an obstacle). */
    readonly through?: readonly string[];
}

/** How an edge meets a node: leaving it along the flow, arriving along the flow, or free of the flow. */
type Way = 'out' | 'in' | 'free';

export interface AvoidOptions {
    /** Space kept between an edge and a node it passes. */
    readonly nodeSpacing: number;
    /** Space between parallel edges. */
    readonly edgeSpacing: number;
    /** The shortest straight run at each end of a route, for an arrowhead or other marker to sit on. */
    readonly endRun: number;
}

/**
 * Routes `edges` around `obstacles` (nodes and ports, by id); returns the route of each edge by id.
 * Edges going through the same nodes (`through`) are routed together, kept apart from each other.
 */
export function routeWithAvoid(avoid: AvoidModule, obstacles: ReadonlyMap<string, Box>, edges: readonly AvoidEdge[], options: AvoidOptions): Map<string, Point[]> {
    const groups = new Map<string, AvoidEdge[]>();
    for (const edge of edges) {
        const key = [...new Set(edge.through ?? [])].sort().join('\n');
        groups.set(key, [...groups.get(key) ?? [], edge]);
    }
    const routes = new Map<string, Point[]>();
    for (const [key, group] of [...groups].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
        const through = new Set(key ? key.split('\n') : []);
        const passable = new Map([...obstacles].filter(([id]) => !through.has(id)));
        for (const [id, route] of routeGroup(avoid, passable, group, options)) routes.set(id, route);
    }
    return routes;
}

function routeGroup(avoid: AvoidModule, obstacles: ReadonlyMap<string, Box>, edges: readonly AvoidEdge[], options: AvoidOptions): Map<string, Point[]> {
    const dir: Record<PortSide, ConnDirFlags> = {
        top: avoid.ConnDirFlag.ConnDirUp, right: avoid.ConnDirFlag.ConnDirRight,
        bottom: avoid.ConnDirFlag.ConnDirDown, left: avoid.ConnDirFlag.ConnDirLeft,
    };
    const opposite: Record<PortSide, PortSide> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
    // A pin's place on its shape, as fractions of its width and height.
    const at = (side: PortSide, along: number): { x: number; y: number } => ({
        top: { x: along, y: 0 }, bottom: { x: along, y: 1 }, left: { x: 0, y: along }, right: { x: 1, y: along },
    })[side];

    const router = new avoid.Router(avoid.RouterFlag.OrthogonalRouting);
    try {
        router.setRoutingParameter(avoid.RoutingParameter.shapeBufferDistance, options.nodeSpacing);
        router.setRoutingParameter(avoid.RoutingParameter.idealNudgingDistance, options.edgeSpacing);
        router.setRoutingParameter(avoid.RoutingParameter.segmentPenalty, 50);
        router.setRoutingOption(avoid.RoutingOption.nudgeOrthogonalSegmentsConnectedToShapes, true);
        router.setRoutingOption(avoid.RoutingOption.nudgeSharedPathsWithCommonEndPoint, true);

        // Obstacles in a fixed order, so the same diagram always routes the same way.
        const shapes = new Map<string, ShapeRef>();
        for (const [id, box] of [...obstacles].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
            if (box.width > 0 && box.height > 0) shapes.set(id, router.addShape(box));
        }
        router.processTransaction();

        // How many edges leave and arrive at each node, for its spread pins; the groups' shared ends.
        const ends = new Map<string, Record<Way, number>>();
        const count = (id: string, way: Way): void => {
            const n = ends.get(id) ?? { out: 0, in: 0, free: 0 };
            n[way]++;
            ends.set(id, n);
        };
        const groupSources = new Map<string, string[]>();
        const wayOf = (edge: AvoidEdge, end: 'source' | 'target'): Way => (edge.free ? 'free' : (end === 'source') !== !!edge.reversed ? 'out' : 'in');
        for (const edge of edges) {
            if (edge.source.kind === 'node') count(edge.source.id, wayOf(edge, 'source'));
            if (edge.target.kind === 'node' && !edge.group) count(edge.target.id, wayOf(edge, 'target'));
            if (edge.group) groupSources.set(edge.group, [...groupSources.get(edge.group) ?? [], edge.source.id]);
        }

        // Pin classes: 1 a node's pins for leaving edges, 2 for arriving ones, 3 for free ones, 4 a
        // port's outer pin, 5 its inner pin, 6+ a group's shared pin.
        const pinned = new Set<string>();
        const groupClass = new Map<string, number>();
        const endOf = (end: AvoidEnd, way: Way, group?: string): { shape: ShapeRef; pin: number } | undefined => {
            const shape = shapes.get(end.id);
            if (!shape) return undefined;
            if (end.kind === 'port') {
                const side = end.inward ? opposite[end.side] : end.side;
                const pin = end.inward ? 5 : 4;
                const key = `${end.id}#${pin}`;
                if (!pinned.has(key)) {
                    pinned.add(key);
                    shape.addPin({ classId: pin, ...at(side, 0.5), directions: dir[side] }).setExclusive(false);
                }
                return { shape, pin };
            }
            if (group) {
                let pin = groupClass.get(group);
                if (pin === undefined) {
                    pin = 6 + groupClass.size;
                    groupClass.set(group, pin);
                    // The side facing the middle of the group's sources.
                    const box = obstacles.get(end.id) as Box;
                    const sources = (groupSources.get(group) ?? []).map(id => obstacles.get(id)).filter((b): b is Box => !!b);
                    const cx = sources.reduce((s, b) => s + b.x + b.width / 2, 0) / Math.max(1, sources.length);
                    const cy = sources.reduce((s, b) => s + b.y + b.height / 2, 0) / Math.max(1, sources.length);
                    const dx = cx - (box.x + box.width / 2);
                    const dy = cy - (box.y + box.height / 2);
                    const allowed = end.sides[way];
                    const wanted: PortSide = Math.abs(dy) * box.width >= Math.abs(dx) * box.height ? (dy < 0 ? 'top' : 'bottom') : (dx < 0 ? 'left' : 'right');
                    const side = allowed.includes(wanted) ? wanted : allowed[0];
                    shape.addPin({ classId: pin, ...at(side, 0.5), directions: dir[side] }).setExclusive(false);
                }
                return { shape, pin };
            }
            const pin = { out: 1, in: 2, free: 3 }[way];
            const key = `${end.id}#${pin}`;
            if (!pinned.has(key)) {
                pinned.add(key);
                const n = end.middle ? 1 : ends.get(end.id)?.[way] ?? 1;
                const box = obstacles.get(end.id) as Box;
                for (const side of end.sides[way]) {
                    const length = side === 'top' || side === 'bottom' ? box.width : box.height;
                    for (let i = 0; i < n; i++) {
                        // A leaving and an arriving pin never at the very same point (libavoid then fails to
                        // route either): a tenth of a pixel apart, which the rounding of the routes hides.
                        const along = ((i + 1) / (n + 1) * length + { out: 0.1, in: -0.1, free: 0.25 }[way]) / length;
                        const added = shape.addPin({ classId: pin, ...at(side, along), directions: dir[side] });
                        if (end.middle) added.setExclusive(false);
                    }
                }
            }
            return { shape, pin };
        };

        const connectors: [string, ConnRef][] = [];
        for (const edge of edges) {
            const source = endOf(edge.source, wayOf(edge, 'source'));
            const target = endOf(edge.target, wayOf(edge, 'target'), edge.group);
            if (!source || !target) continue;
            connectors.push([edge.id, router.addConnector(source, target)]);
        }
        router.processTransaction();

        const routes = new Map<string, Point[]>();
        const boxes = [...obstacles.values()];
        for (const [id, connector] of connectors) routes.set(id, lengthenEnds(tidy(connector.displayRoute()), options.endRun, boxes));
        return routes;
    } finally {
        router.delete();
    }
}

/**
 * A route with its points rounded to half pixels, jogs under 1.5 pixels
 * straightened (pins a fraction of a pixel apart), and without repeated or
 * collinear points.
 */
function tidy(route: readonly Point[]): Point[] {
    const round = (v: number): number => Math.round(v * 2) / 2;
    const points = route.map(p => ({ x: round(p.x), y: round(p.y) }));
    for (let i = 0; i + 2 < points.length; i++) {
        const [a, b, c] = [points[i], points[i + 1], points[i + 2]];
        // a → b a tiny step across the run b → c: move b and c onto a's line.
        if (a.y === b.y && Math.abs(a.x - b.x) < 1.5 && b.x === c.x) { b.x = a.x; c.x = a.x; }
        else if (a.x === b.x && Math.abs(a.y - b.y) < 1.5 && b.y === c.y) { b.y = a.y; c.y = a.y; }
    }
    const result: Point[] = [];
    for (const q of points) {
        const last = result[result.length - 1];
        if (last && last.x === q.x && last.y === q.y) continue;
        const before = result[result.length - 2];
        if (before && last && ((before.x === last.x && last.x === q.x) || (before.y === last.y && last.y === q.y))) result.pop();
        result.push(q);
    }
    return result;
}

/**
 * A route whose first and last runs are at least `run` long: where one is
 * shorter (libavoid turns just outside the space kept around a node), the run
 * before it is moved out, if that crosses no node.
 */
function lengthenEnds(route: Point[], run: number, boxes: readonly Box[]): Point[] {
    const crosses = (a: Point, b: Point): boolean => boxes.some(box => {
        const x1 = Math.min(a.x, b.x), x2 = Math.max(a.x, b.x), y1 = Math.min(a.y, b.y), y2 = Math.max(a.y, b.y);
        return x2 > box.x + 0.5 && x1 < box.x + box.width - 0.5 && y2 > box.y + 0.5 && y1 < box.y + box.height - 0.5;
    });
    const lengthen = (points: Point[]): Point[] => {
        // points[0] the end, points[1] the turn, points[2] the next turn.
        if (points.length < 4) return points;
        const [end, turn, next, after] = points;
        const length = Math.abs(turn.x - end.x) + Math.abs(turn.y - end.y);
        if (length >= run || length === 0) return points;
        const vertical = end.x === turn.x;
        const sign = vertical ? Math.sign(turn.y - end.y) : Math.sign(turn.x - end.x);
        const shift = (run - length) * sign;
        const move = (p: Point): Point => (vertical ? { x: p.x, y: p.y + shift } : { x: p.x + shift, y: p.y });
        const moved = [end, move(turn), move(next), after, ...points.slice(4)];
        // The run after the moved one must not turn round or vanish, and no moved run may cross a node.
        const along = (p: Point): number => (vertical ? p.y : p.x);
        const before = (along(after) - along(next)) * sign;
        const now = (along(after) - along(moved[2])) * sign;
        if (!(before < 0 || now > 0) || crosses(end, moved[1]) || crosses(moved[1], moved[2]) || crosses(moved[2], after)) return points;
        return moved;
    };
    const fromStart = lengthen([...route]);
    return lengthen([...fromStart].reverse()).reverse();
}
