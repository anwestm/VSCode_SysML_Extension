/**
 * Impact Analysis over the model the diagrams use (`ModelIndex`): its
 * elements are the nodes, with the index's ids, and the relationships the
 * language server resolves (`ModelIndex.links`) and containment are the
 * edges. No name is looked up here.
 */
import type { RangeDTO } from 'sysml-v2-lsp';
import type { ModelElement, ModelIndex } from '../diagram/model/modelIndex';

export interface ArchitectureEdge {
    readonly id: string;
    readonly source: string;
    readonly target: string;
    readonly kind: string;
    readonly evidenceId: string;
    readonly uri?: string;
    readonly range?: RangeDTO;
}

/** A document of the model, as Impact Analysis shows it, and the version the model was built from. */
export interface ArchitectureDocument {
    readonly uri: string;
    readonly label: string;
    readonly version?: number;
}

export interface ArchitectureGraph {
    /** The model's elements; an edge's ends and a finding's ids are their `id`s. */
    readonly nodes: readonly ModelElement[];
    readonly edges: readonly ArchitectureEdge[];
    readonly unresolved: number;
    readonly documents: readonly ArchitectureDocument[];
}

export type ArchitectureQuestion = 'removal' | 'requirements' | 'connector' | 'trace';

export interface ArchitectureFinding {
    readonly nodeId: string;
    readonly text: string;
    readonly nodeIds: readonly string[];
    readonly edgeIds: readonly string[];
}

export interface ArchitectureAnswer {
    readonly question: ArchitectureQuestion;
    readonly title: string;
    readonly summary: string;
    readonly findings: readonly ArchitectureFinding[];
    readonly caveats: readonly string[];
}

/** The evidence graph of a model: its elements, their containment, and the relationships between them. */
export function buildArchitectureGraph(index: ModelIndex, documents: readonly ArchitectureDocument[] = []): ArchitectureGraph {
    const nodes = [...index.all()];
    const edges: ArchitectureEdge[] = nodes.flatMap(node => node.ownerId ? [{
        id: `contains-${node.id}`, source: node.ownerId, target: node.id,
        kind: 'containment', evidenceId: node.id,
    }] : []);
    index.links.forEach((link, i) => {
        // Where the server locates it, else at the element that is or declares it, else at its source.
        const at = link.uri && link.range ? link : index.get(link.evidenceId) ?? index.require(link.sourceId);
        edges.push({
            id: `edge-${i}`, source: link.sourceId, target: link.targetId, kind: link.kind,
            evidenceId: link.evidenceId ?? link.sourceId,
            ...(at.uri ? { uri: at.uri } : {}), ...(at.range ? { range: at.range } : {}),
        });
    });
    return { nodes, edges, unresolved: index.unresolvedLinks, documents };
}

/** The name an element is shown by: its own, else its display text. */
export function nameOf(element: ModelElement): string {
    return element.name || element.displayName || '(anonymous)';
}

const reverseImpact = new Set(['dependency', 'specializes', 'specialization', 'typing', 'redefinition', 'subsetting']);
const forwardImpact = new Set(['satisfy', 'verify', 'flow', 'succession', 'transition']);
const symmetricImpact = new Set(['connection', 'binding', 'interface', 'allocation']);
const traceKinds = new Set([...reverseImpact, ...forwardImpact, ...symmetricImpact]);

/** Answer bounded engineering queries without claiming behavior not established by the model. */
export function answerArchitectureQuestion(
    graph: ArchitectureGraph, question: ArchitectureQuestion, selectedId: string, targetId?: string,
): ArchitectureAnswer {
    const byId = new Map(graph.nodes.map(node => [node.id, node]));
    const selected = byId.get(selectedId);
    if (!selected) throw new Error('Select an element in the current model.');
    const caveats = ['Results cover only loaded files and explicit modeled relationships; absent links do not prove independence.'];
    if (graph.unresolved) caveats.push(`${graph.unresolved} relationship endpoint(s) could not be resolved unambiguously.`);
    const adjacency = new Map<string, { node: string; edge: ArchitectureEdge }[]>();
    const connect = (source: string, target: string, edge: ArchitectureEdge): void => {
        const entries = adjacency.get(source) ?? [];
        entries.push({ node: target, edge });
        adjacency.set(source, entries);
    };
    for (const edge of graph.edges) {
        if (question === 'trace') {
            if (!traceKinds.has(edge.kind)) continue;
            connect(edge.source, edge.target, edge);
            connect(edge.target, edge.source, edge);
        } else {
            if (reverseImpact.has(edge.kind) || symmetricImpact.has(edge.kind)) connect(edge.target, edge.source, edge);
            if (forwardImpact.has(edge.kind) || symmetricImpact.has(edge.kind)) connect(edge.source, edge.target, edge);
        }
    }
    if (question === 'connector') {
        const evidence = graph.edges.filter(edge => edge.kind !== 'containment'
            && (edge.evidenceId === selected.id || edge.source === selected.id || edge.target === selected.id));
        const findings = evidence.map(edge => ({ nodeId: edge.evidenceId,
            text: `${byId.get(edge.source)?.qualifiedName} --${edge.kind}--> ${byId.get(edge.target)?.qualifiedName}`,
            nodeIds: [edge.source, edge.target], edgeIds: [edge.id] }));
        return { question, title: `Why does ${nameOf(selected)} exist?`,
            summary: selected.documentation || 'No design rationale is modeled for this element. Its declared links are shown below.',
            findings, caveats: [...caveats, 'A declared connection establishes connectivity, not the author\'s intent.'] };
    }
    const previous = new Map<string, { node: string; edge?: ArchitectureEdge }>();
    previous.set(selected.id, { node: selected.id });
    const queue = [selected.id];
    const removed = new Set([selected.id]);
    if (question === 'removal' || question === 'requirements') {
        for (let index = 0; index < queue.length; index++) {
            for (const node of graph.nodes) {
                if (node.ownerId !== queue[index] || previous.has(node.id)) continue;
                previous.set(node.id, { node: queue[index],
                    edge: graph.edges.find(edge => edge.kind === 'containment' && edge.target === node.id) });
                removed.add(node.id);
                queue.push(node.id);
            }
        }
    }
    if (question === 'removal') {
        for (const edge of graph.edges) {
            if (edge.kind === 'containment') continue;
            if (!removed.has(edge.source) && !removed.has(edge.target)
                && !removed.has(edge.evidenceId)) continue;
            for (const endpoint of [edge.source, edge.target, edge.evidenceId]) {
                if (previous.has(endpoint)) continue;
                previous.set(endpoint, { node: selected.id, edge });
                queue.push(endpoint);
            }
        }
    }
    for (let index = 0; index < queue.length; index++) {
        for (const neighbor of adjacency.get(queue[index]) ?? []) {
            if (previous.has(neighbor.node)) continue;
            previous.set(neighbor.node, { node: queue[index], edge: neighbor.edge });
            queue.push(neighbor.node);
        }
    }
    const path = (nodeId: string): ArchitectureFinding => {
        const nodeIds: string[] = [nodeId];
        const edgeIds: string[] = [];
        let current = nodeId;
        while (current !== selected.id) {
            const step = previous.get(current);
            if (!step) break;
            if (step.edge) edgeIds.unshift(step.edge.id);
            nodeIds.unshift(step.node);
            current = step.node;
        }
        const node = byId.get(nodeId);
        if (!node) throw new Error('The trace refers to an unavailable element. Refresh and retry.');
        const status = question === 'removal' ? removed.has(nodeId) ? 'Removed with selection'
            : 'Potentially affected' : node.kind;
        return { nodeId, text: `${node.qualifiedName} (${status})`, nodeIds, edgeIds };
    };
    if (question === 'trace') {
        const target = targetId && byId.get(targetId);
        if (!target) throw new Error('Choose the implementation element to trace to.');
        caveats.push('Shortest means fewest modeled links; links may be traversed in either direction, not causal order. Containment is excluded.');
        const found = previous.has(target.id);
        const finding = found ? path(target.id) : undefined;
        return { question, title: `${nameOf(selected)} to ${nameOf(target)}`,
            summary: finding ? `Shortest modeled trace: ${finding.edgeIds.length} link(s).`
                : 'No modeled trace connects these elements in the loaded files.',
            findings: finding ? [finding] : [], caveats };
    }
    const impacted = queue.slice(1).filter(id => question !== 'requirements'
        || byId.get(id)?.kind.includes('requirement'));
    caveats.push('Reachability identifies potential engineering impact, not a prediction of physical failure.');
    return { question,
        title: question === 'requirements' ? `Requirements impacted by ${nameOf(selected)}` : `Removing ${nameOf(selected)}`,
        summary: question === 'requirements' ? `${impacted.length} requirement(s) reachable through modeled impact links.`
            : `${queue.length - 1} element(s) are removed with it or potentially affected through modeled links.`,
        findings: impacted.map(path), caveats };
}
