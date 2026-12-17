/** Plain geometry shared by the layout modules: points and axis-aligned boxes, in px. */

import type { PortSide } from '../core/graph';

export interface Point { readonly x: number; readonly y: number }
export interface Box { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

/** The two long sides of `box`: top and bottom of a flat one, left and right of an upright one. */
export function longSides(box: Box): PortSide[] {
    return box.width >= box.height ? ['top', 'bottom'] : ['left', 'right'];
}

/** The side of `box` nearest to `point` (only `sides`, if given); ties go to left, right, top, bottom in that order. */
export function nearestSide(box: Box, point: Point, sides?: readonly PortSide[]): PortSide {
    const distances: [PortSide, number][] = ([
        ['left', Math.abs(point.x - box.x)], ['right', Math.abs(point.x - box.x - box.width)],
        ['top', Math.abs(point.y - box.y)], ['bottom', Math.abs(point.y - box.y - box.height)],
    ] as [PortSide, number][]).filter(([side]) => !sides || sides.includes(side));
    return distances.sort((a, b) => a[1] - b[1])[0][0];
}
