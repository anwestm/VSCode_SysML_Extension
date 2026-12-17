/**
 * The document renderer's pipeline: model → view graph → layout → scene → SVG.
 *
 *   buildDiagramGraph (extension host or tests) — needs only the model index
 *   renderDiagram (webview or tests)            — needs ELK, a text measurer, metrics
 */

import { layoutDiagram, type Box, type ElkLike, type LaidOutDiagram, type LaidOutNode } from './layout/layout';
import type { LayoutMetrics } from './layout/metrics';
import { DEFAULT_METRICS } from './layout/metrics';
import { applyPositions } from './layout/pinned';
import { layoutSequence } from './layout/sequenceLayout';
import type { ViewPositions } from './layout/positions';
import type { ModelIndex } from './model/modelIndex';
import { buildScene, type Scene } from './render/scene';
import { withShortNames, type QualifiedNames } from './views/shortNames';
import type { TextMeasurer } from './notation/text';
import { renderSvg, type SvgOptions } from './render/svg';
import { DEFAULT_NODE_OPTIONS, type NodeOptions } from './views/common';
import { buildActionFlowView, type ActionFlowOptions } from './views/actionFlowView';
import { buildGeneralView } from './views/generalView';
import { buildInterconnectionView, type InterconnectionOptions } from './views/interconnectionView';
import type { DiagramGraph, GraphNode, GraphPort } from './core/graph';
import { layoutDirectionOf, spacedMetrics, type LayoutDirection, type LayoutHints, type LayoutSpacing } from './core/layoutOptions';
import { buildSequenceView } from './views/sequenceView';
import { buildStateTransitionView, type StateTransitionOptions } from './views/stateTransitionView';
import { automaticView, availableViewKinds, type ViewSpec } from './views/viewSpec';
import { definitionOf, hasDecomposition } from './views/decomposition';
import { CATALOGUE } from './notation/catalogue';

export interface GraphOptions extends NodeOptions, InterconnectionOptions, StateTransitionOptions, ActionFlowOptions {
    /**
     * `short` draws qualified names by their last segment (`A::B::Engine` → `Engine`);
     * `full` (the default) qualifies names outside the view's namespace, as Table 4 shows.
     */
    readonly qualifiedNames?: QualifiedNames;
    /** Default direction of the layout (`sysml.diagrams.layoutDirection`); a view's own choice wins. */
    readonly direction?: LayoutDirection;
    /** Room between nodes and layers (`sysml.diagrams.spacing`). */
    readonly spacing?: LayoutSpacing;
    /** Break long chains into rows or columns. */
    readonly wrap?: boolean;
    /** Pack boxes not connected to each other in rows. */
    readonly pack?: boolean;
    /** Width over height that wrapping and packing aim for. */
    readonly aspectRatio?: number;
}

export function buildDiagramGraph(index: ModelIndex, view: ViewSpec, options: GraphOptions = DEFAULT_NODE_OPTIONS): DiagramGraph {
    const built = markNavigation(index, markErrors(index, buildViewGraph(index, view, options)));
    const graph = options.qualifiedNames === 'short' ? withShortNames(built) : built;
    const hints: LayoutHints = {
        ...(options.direction && options.direction !== 'auto' ? { direction: options.direction } : {}),
        ...(options.spacing && options.spacing !== 'normal' ? { spacing: options.spacing } : {}),
        ...(options.wrap ? { wrap: true } : {}),
        ...(options.pack ? { pack: true } : {}),
        ...((options.wrap || options.pack) && options.aspectRatio !== undefined ? { aspectRatio: options.aspectRatio } : {}),
    };
    return Object.keys(hints).length ? { ...graph, layoutHints: hints } : graph;
}

/** Layouts whose nodes are drawn without their insides, so a mark shows there is more to see. */
const DECOMPOSED_LAYOUTS = new Set(['actionFlow', 'stateTransition', 'interconnection']);

/**
 * Navigation through the model (views/decomposition.ts): the context menu's
 * targets for every element node, and `sysml-has-decomposition` (drawn as a
 * rake, styled by the theme) on a node drawn without the content its own
 * standard view shows, such as an action calling a definition.
 */
function markNavigation(index: ModelIndex, graph: DiagramGraph): DiagramGraph {
    const mark = (node: GraphNode): GraphNode => {
        const element = index.get(node.elementId);
        const children = node.children.map(mark);
        if (!element || CATALOGUE[node.production]?.kind !== 'node' || (CATALOGUE[node.production] as { shape?: string }).shape !== 'rect') {
            return { ...node, children };
        }
        const navigation = {
            hasDefinition: !!definitionOf(index, element), hasView: !!automaticView(index, element), isDefinition: element.isDefinition,
            showAs: availableViewKinds(index, element).length > 1,
        };
        const decomposed = DECOMPOSED_LAYOUTS.has(graph.layout) && !node.children.length && !node.lanes && hasDecomposition(index, element);
        return { ...node, children, navigation, ...(decomposed ? { classes: [...node.classes, 'sysml-has-decomposition'] } : {}) };
    };
    return { ...graph, nodes: graph.nodes.map(mark) };
}

function buildViewGraph(index: ModelIndex, view: ViewSpec, options: GraphOptions): DiagramGraph {
    switch (view.kind) {
        case 'interconnection':
            // `render asTreeDiagram` turns an interconnection view into a tree.
            if (view.rendering !== 'tree') return buildInterconnectionView(index, view, options);
            return buildGeneralView(index, view, options);
        case 'actionFlow':
            if (view.rendering === 'tree') return buildGeneralView(index, view, options);
            return buildActionFlowView(index, view, options);
        case 'stateTransition':
            if (view.rendering === 'tree') return buildGeneralView(index, view, options);
            return buildStateTransitionView(index, view, options);
        case 'sequence':
            if (view.rendering === 'tree') return buildGeneralView(index, view, options);
            return buildSequenceView(index, view, options);
        default:
            return buildGeneralView(index, view, options);
    }
}

/** Elements with errors from the language server get `sysml-has-error`, styled by the theme. */
function markErrors(index: ModelIndex, graph: DiagramGraph): DiagramGraph {
    const mark = <T extends { readonly elementId?: string; readonly classes: readonly string[] }>(item: T): T =>
        index.hasError(item.elementId) ? { ...item, classes: [...item.classes, 'sysml-has-error'] } : item;
    const markPort = (port: GraphPort): GraphPort => ({ ...mark(port), ports: port.ports.map(markPort) });
    const markNode = (node: GraphNode): GraphNode => ({ ...mark(node), children: node.children.map(markNode), ports: node.ports.map(markPort) });
    return { ...graph, nodes: graph.nodes.map(markNode) };
}

export interface RenderOptions {
    readonly elk: ElkLike;
    readonly measurer: TextMeasurer;
    readonly metrics?: LayoutMetrics;
    readonly lineJumps?: boolean;
    readonly svg?: SvgOptions;
    /** Positions placed by hand (layout/positions.ts), applied over the automatic layout. */
    readonly positions?: ViewPositions;
}

export interface RenderResult {
    readonly layout: LaidOutDiagram;
    readonly scene: Scene;
    readonly svg: string;
}

export async function renderDiagram(full: DiagramGraph, options: RenderOptions): Promise<RenderResult> {
    const metrics = spacedMetrics(options.metrics ?? DEFAULT_METRICS, full.layoutHints?.spacing);
    const graph = withoutHidden(full, options.positions?.hidden);
    const direction = layoutDirectionOf(full, options.positions);
    // A sequence view has a layout of its own (lifelines and rows), not ELK's.
    const elkOptions = {
        elk: options.elk, measurer: options.measurer, metrics, lineJumps: options.lineJumps, direction,
        wrap: full.layoutHints?.wrap, pack: full.layoutHints?.pack, aspectRatio: full.layoutHints?.aspectRatio,
    };
    const automatic = graph.layout === 'sequence'
        ? layoutSequence(graph, options.measurer, metrics)
        : await layoutDiagram(graph, elkOptions);
    // Nodes placed by hand: ELK lays the view out again, interactively, from their places
    // (one layout algorithm for both). Wrapping and packing are ELK's own placement, not taken.
    const pins = graph.layout === 'sequence' ? {} : options.positions?.nodes ?? {};
    const laid = Object.keys(pins).length
        ? await layoutDiagram(graph, { ...elkOptions, wrap: false, pack: false, hints: placesByHand(automatic, pins) })
        : automatic;
    // What is left to apply by hand: moved labels (ports and edge routes are ELK's in this prototype).
    const rest = options.positions && { nodes: {}, labels: options.positions.labels };
    const layout = applyPositions(laid, rest, { metrics, lineJumps: options.lineJumps });
    const scene = buildScene(layout, metrics);
    return { layout, scene, svg: renderSvg(scene, options.svg) };
}

/**
 * The places of all nodes for an interactive layout: a node placed by hand at
 * its place (relative to its parent, or to the view frame), any other node
 * where the automatic layout put it, moved with its parent.
 */
function placesByHand(automatic: LaidOutDiagram, pins: ViewPositions['nodes']): Map<string, { x: number; y: number; width?: number; height?: number }> {
    const places = new Map<string, { x: number; y: number; width?: number; height?: number }>();
    const visit = (node: LaidOutNode, oldParent: Box, newParent: { x: number; y: number }): void => {
        const pin = pins[node.node.id];
        const at = pin
            ? { x: newParent.x + pin.x, y: newParent.y + pin.y }
            : { x: newParent.x + node.box.x - oldParent.x, y: newParent.y + node.box.y - oldParent.y };
        places.set(node.node.id, { ...at, width: pin?.width, height: pin?.height });
        node.children.forEach(child => visit(child, node.box, at));
    };
    automatic.nodes.forEach(node => visit(node, automatic.frame.box, automatic.frame.box));
    return places;
}

/**
 * The graph without the nodes and edges hidden from the view by hand
 * (positions.ts `hidden`), with what lies inside a hidden node and the edges
 * to it. Hidden before layout, so the rest closes up.
 */
export function withoutHidden(graph: DiagramGraph, hidden: readonly string[] | undefined): DiagramGraph {
    if (!hidden?.length) return graph;
    const ids = new Set(hidden);
    const gone = new Set<string>();
    const dropAll = (node: GraphNode): void => {
        gone.add(node.id);
        const ports = (list: readonly GraphPort[]): void => list.forEach(port => { gone.add(port.id); ports(port.ports); });
        ports(node.ports);
        node.children.forEach(dropAll);
    };
    const keep = (nodes: readonly GraphNode[]): GraphNode[] => nodes.flatMap(node => {
        if (ids.has(node.id)) {
            dropAll(node);
            return [];
        }
        return [{ ...node, children: keep(node.children) }];
    });
    const nodes = keep(graph.nodes);
    if (!gone.size && !graph.edges.some(edge => ids.has(edge.id))) return graph;
    return { ...graph, nodes, edges: graph.edges.filter(edge => !ids.has(edge.id) && !gone.has(edge.source) && !gone.has(edge.target)) };
}
