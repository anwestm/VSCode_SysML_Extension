/**
 * Options that shape a diagram's layout: direction, spacing, wrapping, packing,
 * the aspect ratio they aim for and where port names are drawn. Types, defaults and validation, in one
 * place for the settings, Markdown fences, layout files and the layout itself.
 */

/**
 * `auto`: general views (trees, nesting) grow downwards, flows and
 * interconnections to the right. `down` and `right` force one direction.
 */
export type LayoutDirection = 'auto' | 'down' | 'right';
export const LAYOUT_DIRECTIONS: readonly LayoutDirection[] = ['auto', 'down', 'right'];
/** Default of `sysml.diagrams.layoutDirection`. */
export const DEFAULT_LAYOUT_DIRECTION: LayoutDirection = 'down';

/** Room between nodes and between layers: `normal` is the layout's own metrics. */
export type LayoutSpacing = 'compact' | 'normal' | 'spacious';
export const LAYOUT_SPACINGS: readonly LayoutSpacing[] = ['compact', 'normal', 'spacious'];
/** Default of `sysml.diagrams.spacing`. */
export const DEFAULT_LAYOUT_SPACING: LayoutSpacing = 'normal';

/**
 * Where the names of ports are drawn. `outside`: beside the port, outside the box it belongs to
 * (the notation of the specification). `inside`: inside the box the port sits on, as if the port
 * names were declared in the box, which sizes itself to hold them.
 */
export type PortLabels = 'outside' | 'inside';
export const PORT_LABEL_MODES: readonly PortLabels[] = ['outside', 'inside'];
/** Default of `sysml.diagrams.portLabels`. */
export const DEFAULT_PORT_LABELS: PortLabels = 'outside';

/** Width over height of an A4 page, portrait; the default of `sysml.diagrams.aspectRatio`. */
export const PAGE_ASPECT_RATIO = 0.7;

export interface LayoutHints {
    readonly direction?: LayoutDirection;
    readonly spacing?: LayoutSpacing;
    /** Break long chains into rows or columns (`sysml.diagrams.wrapLongFlows`). */
    readonly wrap?: boolean;
    /** Pack boxes not connected to each other in rows (`sysml.diagrams.packUnconnected`). */
    readonly pack?: boolean;
    /** Width over height that wrapping and packing aim for (`sysml.diagrams.aspectRatio`). */
    readonly aspectRatio?: number;
    /** Where port names are drawn (`sysml.diagrams.portLabels`); absent: outside. */
    readonly portLabels?: PortLabels;
}

export function isLayoutDirection(value: unknown): value is LayoutDirection {
    return (LAYOUT_DIRECTIONS as readonly unknown[]).includes(value);
}

export function isLayoutSpacing(value: unknown): value is LayoutSpacing {
    return (LAYOUT_SPACINGS as readonly unknown[]).includes(value);
}

export function isPortLabels(value: unknown): value is PortLabels {
    return (PORT_LABEL_MODES as readonly unknown[]).includes(value);
}

/** `value` if it is a direction, else `fallback`. */
export function layoutDirectionOr(value: unknown, fallback: LayoutDirection = DEFAULT_LAYOUT_DIRECTION): LayoutDirection {
    return isLayoutDirection(value) ? value : fallback;
}

/** `value` if it is a spacing, else `fallback`. */
export function layoutSpacingOr(value: unknown, fallback: LayoutSpacing = DEFAULT_LAYOUT_SPACING): LayoutSpacing {
    return isLayoutSpacing(value) ? value : fallback;
}

/** `value` if it is a port label mode, else `fallback`. */
export function portLabelsOr(value: unknown, fallback: PortLabels = DEFAULT_PORT_LABELS): PortLabels {
    return isPortLabels(value) ? value : fallback;
}

/** `sysml.diagrams.aspectRatio`, kept within what makes sense for a page or a screen. */
export function clampAspectRatio(value: number | undefined): number {
    return typeof value === 'number' && Number.isFinite(value) ? Math.min(4, Math.max(0.25, value)) : PAGE_ASPECT_RATIO;
}

/** The direction a graph is laid out in: the view's own choice, else the graph's hint, else `auto`. */
export function layoutDirectionOf<P extends { readonly direction?: LayoutDirection }>(
    graph: { readonly layoutHints?: LayoutHints }, positions?: P,
): LayoutDirection {
    return positions?.direction ?? graph.layoutHints?.direction ?? 'auto';
}

/** Where port names are drawn: the view's own choice, else the graph's hint, else outside. */
export function portLabelsOf<P extends { readonly portLabels?: PortLabels }>(
    graph: { readonly layoutHints?: LayoutHints }, positions?: P,
): PortLabels {
    return positions?.portLabels ?? graph.layoutHints?.portLabels ?? DEFAULT_PORT_LABELS;
}

/** The direction ELK lays a graph of this layout kind out in. */
export function elkDirection(graph: { readonly layout: string }, direction: LayoutDirection = 'auto'): 'DOWN' | 'RIGHT' {
    if (direction === 'down') return 'DOWN';
    if (direction === 'right') return 'RIGHT';
    return graph.layout === 'tree' || graph.layout === 'nested' ? 'DOWN' : 'RIGHT';
}

/** The spacing part of the layout metrics (layout/metrics.ts). */
export interface SpacingMetrics {
    readonly nodeSpacing: number;
    readonly layerSpacing: number;
    readonly edgeSpacing: number;
    readonly edgeNodeSpacing: number;
    readonly nestedPadding: number;
    readonly framePadding: number;
}

/** Spacing metrics scaled for `compact` and `spacious`; sizes of nodes and text are kept. */
export function spacedMetrics<M extends SpacingMetrics>(metrics: M, spacing: LayoutSpacing | undefined): M {
    const factor = spacing === 'compact' ? 0.6 : spacing === 'spacious' ? 1.5 : 1;
    if (factor === 1) return metrics;
    const scaled = (value: number): number => Math.round(value * factor);
    return {
        ...metrics,
        nodeSpacing: scaled(metrics.nodeSpacing),
        layerSpacing: scaled(metrics.layerSpacing),
        edgeSpacing: Math.max(6, scaled(metrics.edgeSpacing)),
        edgeNodeSpacing: Math.max(8, scaled(metrics.edgeNodeSpacing)),
        nestedPadding: Math.max(12, scaled(metrics.nestedPadding)),
        framePadding: Math.max(12, scaled(metrics.framePadding)),
    };
}
