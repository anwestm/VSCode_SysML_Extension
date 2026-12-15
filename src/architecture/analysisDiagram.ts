/**
 * The Impact Analysis graph drawn as a diagram: the elements an answer
 * reaches, each as the node it is on a diagram (the model element's name
 * compartment, from the same model as the diagrams), and the modeled links
 * between them in the diagrams' notation: ◆ for containment, the Table 4
 * arrows for specialization, typing, subsetting and redefinition, connection
 * lines, flows and transitions, and dashed «keyword» arrows for satisfy,
 * verify and dependencies. Node and edge ids are the analysis graph's, so a
 * finding's trace can be marked in the drawing. Both are the model index's,
 * so an analysis node is the element itself.
 */

import type { ModelElement, ModelIndex } from '../diagram/model/modelIndex';
import type { Production } from '../diagram/notation/catalogue';
import type { LabelContext } from '../diagram/notation/labels';
import { line, seg } from '../diagram/notation/text';
import { DEFAULT_NODE_OPTIONS, elementNode } from '../diagram/views/common';
import type { DiagramGraph, GraphEdge, GraphNode } from '../diagram/core/graph';
import { nameOf, type ArchitectureAnswer, type ArchitectureEdge, type ArchitectureGraph } from './architectureGraph';

/** Nodes drawn at most; the rest of a large answer is listed, not drawn. */
export const MAX_ANALYSIS_NODES = 60;

const EDGE_PRODUCTIONS: Readonly<Record<string, Production>> = {
    containment: 'composite-feature-membership',
    specializes: 'subclassification', specialization: 'subclassification', subclassification: 'subclassification',
    typing: 'definition', redefinition: 'redefinition', subsetting: 'subsetting',
    connection: 'connection-graphical', interface: 'interface-connection', binding: 'binding-connection',
    flow: 'flow', succession: 'aflow-succession', transition: 'transition', allocation: 'allocate-relationship',
};

/** Links whose line says what they are; any other kind is a dashed arrow with its «keyword». */
const SELF_EVIDENT = new Set(['containment', 'specializes', 'specialization', 'subclassification', 'typing', 'redefinition', 'subsetting', 'flow', 'succession', 'transition']);

/** Connections drawn through the connection usage that declares them, when it is drawn too. */
const THROUGH_EVIDENCE = new Set(['connection', 'interface', 'binding', 'allocation']);

export interface AnalysisDiagram {
    readonly graph: DiagramGraph;
    /** Elements of the answer not drawn (beyond MAX_ANALYSIS_NODES). */
    readonly omitted: number;
}

/** The elements and links of an answer (or of the subject alone), as a diagram. */
export function analysisDiagram(
    index: ModelIndex, graph: ArchitectureGraph, subjectId: string, answer?: ArchitectureAnswer,
): AnalysisDiagram {
    const byId = new Map(graph.nodes.map(node => [node.id, node]));
    const edgeById = new Map(graph.edges.map(edge => [edge.id, edge]));
    // The subject first, then each finding's trace in order, so a cut keeps the nearest elements.
    const wanted: string[] = [subjectId];
    const edgeIds = new Set<string>();
    for (const finding of answer?.findings ?? []) {
        for (const id of finding.edgeIds) {
            const edge = edgeById.get(id);
            if (!edge) continue;
            edgeIds.add(id);
            wanted.push(edge.source, edge.target, edge.evidenceId);
        }
        wanted.push(...finding.nodeIds);
    }
    const unique = [...new Set(wanted)].filter(id => byId.has(id));
    const drawn = unique.slice(0, MAX_ANALYSIS_NODES);
    const visible = new Set(drawn);
    const elements = new Map(drawn.map(id => [id, index.get(id)]));
    const shown = new Set([...elements.values()].filter((e): e is ModelElement => !!e).map(e => e.id));
    // Names relative to the subject's package, as in a view declared there.
    let namespace = elements.get(subjectId);
    while (namespace && namespace.kind !== 'package') namespace = namespace.ownerId ? index.get(namespace.ownerId) : undefined;
    const context: LabelContext = { index, shown, viewNamespaceId: namespace?.id };

    const nodes: GraphNode[] = drawn.map(id => {
        const node = byId.get(id) as ModelElement;
        const element = elements.get(id);
        const classes = id === subjectId ? ['sysml-analysis-subject'] : [];
        if (element) {
            const base = elementNode(index, element, context, DEFAULT_NODE_OPTIONS, new Set(), id);
            return { ...base, compartments: [], children: [], ports: [], classes: [...base.classes, ...classes] };
        }
        return {
            id, production: /\bdef\b/.test(node.kind) ? 'extended-def' : 'extended-usage',
            header: [line('keyword', seg(`«${node.kind}»`, 'kw')), line('name', seg(nameOf(node), 'name'))],
            compartments: [], children: [], ports: [], classes: [`sysml-kind-${node.kind.replace(/\W+/g, '-')}`, ...classes],
        };
    });

    const edges: GraphEdge[] = [];
    for (const id of edgeIds) {
        const edge = edgeById.get(id) as ArchitectureEdge;
        if (!visible.has(edge.source) || !visible.has(edge.target) || edge.source === edge.target) continue;
        const production = EDGE_PRODUCTIONS[edge.kind] ?? 'dependency';
        const labels = SELF_EVIDENT.has(edge.kind) || production === 'binding-connection' ? []
            : [{ placement: 'center' as const, lines: [line('edge-label', `«${edge.kind === 'allocation' ? 'allocate' : edge.kind}»`)] }];
        const base = { production, labels, layoutReversed: false, classes: [`sysml-analysis-${edge.kind.replace(/\W+/g, '-')}`] };
        const through = THROUGH_EVIDENCE.has(edge.kind) && edge.evidenceId !== edge.source && edge.evidenceId !== edge.target
            && visible.has(edge.evidenceId);
        if (through) {
            edges.push({ ...base, id, source: edge.source, target: edge.evidenceId, labels: [] });
            edges.push({ ...base, id: `${id}-target`, source: edge.evidenceId, target: edge.target });
        } else {
            // Specializations point at the general and memberships hang below the owner, as in a General View.
            edges.push({ ...base, id, source: edge.source, target: edge.target, layoutReversed: production === 'subclassification' || production === 'definition' || production === 'subsetting' || production === 'redefinition' });
        }
    }
    const subject = byId.get(subjectId);
    const title = answer?.title ?? (subject ? nameOf(subject) : '');
    return {
        graph: {
            frame: { viewId: 'analysis', production: 'framed-view', tab: [line('frame-tab', seg(title, 'name'))], infoTopRight: [], infoBottomRight: [] },
            layout: 'tree', nodes, edges,
        },
        omitted: unique.length - drawn.length,
    };
}
